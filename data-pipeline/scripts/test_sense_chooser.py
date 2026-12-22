"""Rule under test: every step after the topic ends on a sense that was offered
for that step, or on a phrase node, and nothing the model says can do more."""
import json
import re
import sqlite3
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "grading_sidecar"))
import sense_chooser as sc
from models import ChainRecord, compute_chain_signature


@pytest.fixture
def conn(monkeypatch):
    monkeypatch.setattr(sc, "_lemma_variants", lambda w: [w[:-1]] if w.endswith("s") else [])
    c = sqlite3.connect(":memory:")
    c.execute("CREATE TABLE synsets (synset_id TEXT, pos TEXT, definition TEXT)")
    c.execute("CREATE TABLE lemmas (lemma TEXT, synset_id TEXT)")
    rows = [("1", "grief", "n", "intense sorrow"), ("2", "mass", "n", "the property of a body"),
            ("3", "critical mass", "n", "the minimum amount required to start something"),
            ("4", "wound", "n", "an injury to the skin"), ("5", "wound", "n", "a hurt to feeling"),
            ("6", "wound", "v", "cause injuries"), ("7", "droplet", "n", "a tiny drop")]
    for sid, lemma, pos, definition in rows:
        c.execute("INSERT INTO synsets VALUES (?,?,?)", (sid, pos, definition))
        c.execute("INSERT INTO lemmas VALUES (?,?)", (lemma, sid))
    c.commit()
    return c


def record(*steps, version="chain.v1"):
    chain = [{"phrase": p, "head": h, "synset_id": s, "gloss": f"gloss of {p}"} for p, h, s in steps]
    return {"schema_version": version, "topic": chain[0]["phrase"],
            "topic_synset_id": chain[0]["synset_id"], "vehicle": chain[-1]["phrase"],
            "vehicle_synset_id": chain[-1]["synset_id"], "proposer": "p", "round": 1,
            "chain": chain, "generated_at": "2026-12-22T00:00:00Z",
            "chain_signature": compute_chain_signature("p", [s["phrase"] for s in chain])}


GRIEF = ("grief", "grief", "1")


def ids(senses):
    return [s["synset_id"] for s in senses]


def test_a_phrase_with_its_own_entry_offers_that_entry_before_the_head_word(conn):
    assert ids(sc.offered_senses(conn, "critical mass", "mass")) == ["3", "2"]


def test_an_inflected_word_with_no_entry_offers_its_base_form(conn):
    assert ids(sc.offered_senses(conn, "droplets", "droplets")) == ["7"]
    assert sc.offered_senses(conn, "zzz", "zzz") == []


def test_the_prompt_shows_the_modifier_the_chain_and_every_offered_sense(conn):
    step = sc.steps_of(conn, record(GRIEF, ("buried wound", "wound", "4")))[0]
    text = sc.build_prompt([step])
    for part in ("buried wound", "grief > [buried wound]", "gloss of buried wound",
                 "an injury to the skin", "a hurt to feeling", "cause injuries"):
        assert part in text


def choose(conn, reply, rec=None):
    rec = rec or record(GRIEF, ("buried wound", "wound", "4"))
    steps = sc.steps_of(conn, rec)
    chosen = sc.parse_reply(reply, steps)
    return sc.apply_choices(rec, {steps[k]["index"]: v for k, v in chosen.items()})


def test_the_chosen_sense_replaces_the_old_pick_and_the_record_stays_valid(conn):
    out = choose(conn, [{"step": 1, "sense": 2}])
    assert out["chain"][1]["synset_id"] == out["vehicle_synset_id"] == "5"
    assert out["chain"][1]["node_ref"] == out["vehicle_node_ref"] == "syn:5"
    ChainRecord.model_validate(out)


def test_no_fitting_sense_makes_a_phrase_node(conn):
    out = choose(conn, [{"step": 1, "sense": 0}])
    assert out["chain"][1]["synset_id"] is None and out["vehicle_synset_id"] is None
    assert out["vehicle_node_ref"] == "vec:buried_wound"
    ChainRecord.model_validate(out)


@pytest.mark.parametrize("reply", [
    [], [{"step": 1}], [{"step": 1, "sense": 9}], [{"step": 1, "sense": -1}],
    [{"step": 1, "sense": "2"}], [{"step": 1, "sense": True}], [{"step": 7, "sense": 1}], ["2"],
    [{"step": 1, "sense": 1}, {"step": 1, "sense": 2}]])
def test_an_answer_that_was_not_offered_keeps_the_old_pick_and_is_logged(conn, reply, caplog):
    out = choose(conn, reply)
    assert out["chain"][1]["synset_id"] == "4"
    assert "keeping" in caplog.text


def test_a_vehicle_never_lands_on_the_topic_sense(conn):
    rec = record(("wound", "wound", "5"), ("sore", "sore", "1"), ("old wound", "wound", "4"))
    out = choose(conn, [{"step": 1, "sense": 0}, {"step": 2, "sense": 2}], rec)
    assert out["vehicle_synset_id"] == "4"


def test_the_topic_and_the_signature_never_change(conn):
    rec = record(GRIEF, ("buried wound", "wound", "4"))
    out = choose(conn, [{"step": 1, "sense": 2}], rec)
    assert out["chain"][0]["synset_id"] == "1"
    assert out["chain_signature"] == rec["chain_signature"]


def test_a_graders_own_sense_ticks_survive(conn):
    rec = record(GRIEF, ("buried wound", "wound", "4"), version="chain.v2")
    rec["chain"][1]["apt_senses"] = [{"synset_id": "4", "source": "intended"},
                                     {"synset_id": "6", "source": "operator"}]
    out = choose(conn, [{"step": 1, "sense": 2}], rec)
    assert out["chain"][1]["apt_senses"] == [{"synset_id": "5", "source": "intended"},
                                             {"synset_id": "6", "source": "operator"}]


def run(conn, tmp_path, recs, model_fn, **kw):
    src, out = tmp_path / "in.jsonl", tmp_path / "out.jsonl"
    src.write_text("".join(json.dumps(r) + "\n" for r in recs))
    summary = sc.run_file(conn, src, out, tmp_path / "cache.jsonl", model_fn, "haiku", **kw)
    return summary, [json.loads(x) for x in out.read_text().splitlines()] if out.exists() else None


RECS = [record(GRIEF, ("buried wound", "wound", "4")), record(GRIEF, ("critical mass", "mass", "2"))]


def test_a_stopped_run_resumes_without_paying_twice(conn, tmp_path):
    calls = []

    def flaky(prompt):
        calls.append(prompt)
        if len(calls) == 2:
            raise RuntimeError("limit")
        return [{"step": 1, "sense": 1}]

    with pytest.raises(RuntimeError):
        run(conn, tmp_path, RECS, flaky, batch_chains=1)
    assert not (tmp_path / "out.jsonl").exists()
    _, rows = run(conn, tmp_path, RECS, flaky, batch_chains=1)
    assert len(calls) == 3
    assert [r["vehicle_synset_id"] for r in rows] == ["4", "3"]
    run(conn, tmp_path, RECS, flaky, batch_chains=1)
    assert len(calls) == 3


def test_a_refused_answer_is_asked_again_on_the_next_run(conn, tmp_path):
    summary, _ = run(conn, tmp_path, RECS[:1], lambda p: [])
    assert summary["kept_old_pick"] == 1
    summary, rows = run(conn, tmp_path, RECS[:1], lambda p: [{"step": 1, "sense": 2}])
    assert summary["kept_old_pick"] == 0 and rows[0]["vehicle_synset_id"] == "5"


WANTED = {"buried wound": "a hurt to feeling", "wound": "an injury to the skin",
          "critical mass": "the minimum amount required to start something",
          "droplets": "a tiny drop"}


def reads_the_prompt(calls=None):
    """A model that finds each step's wanted definition and answers with the number
    printed beside it, so a prompt numbered differently from the parser fails."""
    def model(prompt):
        if calls is not None:
            calls.append(prompt)
        reply = []
        for block in re.split(r"\n\n(?=Step )", prompt)[1:]:
            n, phrase = re.match(r"Step (\d+): (.+?) \(head word", block).groups()
            number = re.search(rf"(\d+)\. \(\w\) {re.escape(WANTED[phrase])}$", block, re.M)
            reply.append({"step": int(n), "sense": int(number.group(1))})
        return reply[::-1]
    return model


LONG = [record(GRIEF, ("critical mass", "mass", "2"), ("wound", "wound", "5")),
        record(GRIEF, ("droplets", "droplets", None), ("buried wound", "wound", "4"))]


def test_every_step_of_a_mixed_batch_gets_the_sense_the_model_read(conn, tmp_path):
    summary, rows = run(conn, tmp_path, LONG, reads_the_prompt())
    assert [[s["synset_id"] for s in r["chain"][1:]] for r in rows] == [["3", "4"], ["7", "5"]]
    assert summary["steps"] == summary["changed"] == 4
    assert summary["kept_old_pick"] == summary["phrase_nodes"] == 0


@pytest.mark.parametrize("change", ["gloss", "chain", "model"])
def test_a_saved_answer_is_reused_only_for_the_same_question(conn, tmp_path, change):
    calls = []
    run(conn, tmp_path, LONG, reads_the_prompt(calls))
    recs, model = json.loads(json.dumps(LONG)), "haiku"
    if change == "gloss":
        recs[0]["chain"][1]["gloss"] = "another meaning"
    elif change == "chain":
        recs[0]["chain"][0]["phrase"] = recs[0]["topic"] = "sorrow"
    else:
        model = "sonnet"
    src = tmp_path / "again.jsonl"
    src.write_text("".join(json.dumps(r) + "\n" for r in recs))
    sc.run_file(conn, src, tmp_path / "o2.jsonl", tmp_path / "cache.jsonl",
                reads_the_prompt(calls), model)
    assert len(calls) == 2


def test_a_cache_line_cut_short_is_asked_again(conn, tmp_path, caplog):
    calls = []
    run(conn, tmp_path, LONG, reads_the_prompt(calls))
    cache = tmp_path / "cache.jsonl"
    cache.write_text(cache.read_text()[:-20])
    _, rows = run(conn, tmp_path, LONG, reads_the_prompt(calls))
    assert len(calls) == 2 and calls[1].count("\nStep ") == 1 and "unreadable" in caplog.text
    assert rows[1]["vehicle_synset_id"] == "5"
    run(conn, tmp_path, LONG, reads_the_prompt(calls))
    assert len(calls) == 2


def test_a_step_without_a_gloss_is_left_alone(conn, tmp_path):
    rec = record(GRIEF, ("wound", "wound", "5"))
    del rec["chain"][1]["gloss"]
    summary, rows = run(conn, tmp_path, [rec], reads_the_prompt())
    assert summary["steps"] == 0 and rows[0]["vehicle_synset_id"] == "5"


def test_a_choice_refused_by_the_topic_rule_is_counted(conn, tmp_path):
    rec = record(("wound", "wound", "5"), ("buried wound", "wound", "4"))
    summary, rows = run(conn, tmp_path, [rec], reads_the_prompt())
    assert summary["kept_old_pick"] == 1 and rows[0]["vehicle_synset_id"] == "4"


def test_a_failed_write_leaves_the_old_output_whole(conn, tmp_path, monkeypatch):
    run(conn, tmp_path, LONG, reads_the_prompt())
    before = (tmp_path / "out.jsonl").read_text()
    monkeypatch.setattr(sc, "apply_choices", lambda *a: 1 / 0)
    with pytest.raises(ZeroDivisionError):
        run(conn, tmp_path, LONG, reads_the_prompt())
    assert (tmp_path / "out.jsonl").read_text() == before


def test_the_command_line_passes_the_chosen_model_on(conn, tmp_path, monkeypatch):
    import types
    seen = []
    db = tmp_path / "lex.db"
    disk = sqlite3.connect(db)
    conn.backup(disk)
    disk.close()
    fake = types.ModuleType("claude_client")
    fake.prompt_json = lambda p, model, expect: seen.append(model) or reads_the_prompt()(p)
    monkeypatch.setitem(sys.modules, "claude_client", fake)
    monkeypatch.setattr(sc, "_get_lemmatiser", lambda: None)
    src = tmp_path / "in.jsonl"
    src.write_text(json.dumps(LONG[0]) + "\n")
    assert sc.main(["--db", str(db), "--in", str(src), "--out", str(tmp_path / "o.jsonl"),
                    "--model", "small"]) == 0
    assert seen == ["small"]


def test_a_step_with_nothing_on_offer_costs_no_call(conn, tmp_path):
    def never(prompt):
        raise AssertionError("called")
    _, rows = run(conn, tmp_path, [record(GRIEF, ("zzz", "zzz", None))], never)
    assert rows[0]["vehicle_node_ref"] == "vec:zzz"
