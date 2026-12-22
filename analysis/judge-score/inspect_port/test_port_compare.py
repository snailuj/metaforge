"""Guards: the comparison passes only when every row of every set carries the old
harness's verdict and each June kappa equals the saved one."""
import hashlib
import json

import pytest

import cache_only
import compare

# (rep, signature, gold, old harness verdict: 1 live, 0 dead, None abstained)
JUNE = {
    # 3 of 4 agree; chance 0.5 x 0.25 + 0.5 x 0.75 = 0.5; kappa 0.5.
    "old": [(0, "a", "live", 1), (0, "b", "dead", 0), (1, "a", "live", 0),
            (1, "b", "dead", 0)],
    # 4 of 5 scored agree; chance 0.4 x 0.6 + 0.6 x 0.4 = 0.48; kappa 8/13.
    "cleaned": [(0, "a", "live", 1), (0, "b", "live", 1), (0, "c", "dead", 0),
                (0, "d", "dead", 1), (0, "e", "dead", 0), (0, "f", "live", None)],
}
JUNE_KAPPA = {"old": 0.5, "cleaned": 8 / 13}
# (signature, gold or "", edge verdict). Scored 3, 2 agree, chance 4/9; kappa 0.4.
HARVEST = [("p", "live", "dead"), ("q", "dead", "dead"), ("r", "", "live"),
           ("s", "live", "live")]


def jsonl(path, records):
    path.write_text("".join(json.dumps(r) + "\n" for r in records))


def reply(model, prompt, verdict):
    return {"key": hashlib.sha256(f"{model}\0{prompt}".encode()).hexdigest(),
            "raw": {"verdict": verdict}}


def sample(rep, signature, gold, prompt):
    return {"id": f"{rep}:{signature}", "input": prompt, "target": gold,
            "metadata": {"chain_signature": signature, "rep": rep}}


@pytest.fixture
def files(tmp_path, monkeypatch):
    for owner, name in cache_only.NETWORK_ENTRY_POINTS:
        monkeypatch.setattr(owner, name, getattr(owner, name))  # restored after
    calls, replies = [], []
    for run, rows in JUNE.items():
        samples = []
        for rep, signature, gold, pred in rows:
            prompt = f"{run} {rep} {signature}\n"
            samples.append(sample(rep, signature, gold, prompt))
            if pred is not None:
                replies.append(reply("sonnet", prompt, ["dead", "live"][pred]))
            calls.append({"run": run, "rep": rep, "chain_signature": signature,
                          "gold": int(gold == "live"), "pred": pred})
        jsonl(tmp_path / f"june_{run}.jsonl", samples)
        (tmp_path / f"result_{run}.json").write_text(json.dumps(
            {"kappa": JUNE_KAPPA[run]}))
    jsonl(tmp_path / "harvest_r1.jsonl",
          [sample(0, sig, gold, f"harvest {sig}\n") for sig, gold, _ in HARVEST])
    jsonl(tmp_path / "june_calls.jsonl", calls)
    jsonl(tmp_path / "edges.jsonl",
          [{"chain_signature": sig, "judge_verdict": v} for sig, _, v in HARVEST])
    jsonl(tmp_path / "june_cache.jsonl", replies)
    jsonl(tmp_path / "harvest_cache.jsonl",
          [reply("anthropic/claude-sonnet-4.6", f"harvest {sig}\n", v)
           for sig, _, v in HARVEST])
    return tmp_path


def run_compare(files):
    code = compare.main([
        "--samples-dir", str(files), "--june-calls", str(files / "june_calls.jsonl"),
        "--june-results", str(files), "--edges", str(files / "edges.jsonl"),
        "--june-cache", str(files / "june_cache.jsonl"),
        "--harvest-cache", str(files / "harvest_cache.jsonl"),
        "--log-dir", str(files / "logs"), "--summary", str(files / "summary.json")])
    return code, json.loads((files / "summary.json").read_text())["sets"]


def edit(path, change):
    records = [json.loads(line) for line in path.read_text().splitlines()]
    jsonl(path, change(records))


def counts(got):
    return {k: got[k] for k in ("rows", "agree", "disagree", "missing", "extra",
                                "gold_mismatch", "abstain", "cache_miss", "ok")}


CLEAN = {"disagree": 0, "missing": 0, "extra": 0, "gold_mismatch": 0, "abstain": 0,
         "cache_miss": 0, "ok": True}


def test_matching_sets_pass_with_hand_computed_figures(files):
    code, sets = run_compare(files)
    assert code == 0
    assert counts(sets["june_old"]) == {**CLEAN, "rows": 4, "agree": 4}
    assert counts(sets["june_cleaned"]) == {
        **CLEAN, "rows": 6, "agree": 6, "abstain": 1, "cache_miss": 1}
    assert counts(sets["harvest_r1"]) == {**CLEAN, "rows": 4, "agree": 4}
    assert sets["june_old"]["kappa"] == pytest.approx(0.5)
    assert sets["june_cleaned"]["kappa"] == pytest.approx(8 / 13)
    assert sets["harvest_r1"]["kappa"] == pytest.approx(0.4)
    assert sets["harvest_r1"]["accuracy"] == pytest.approx(2 / 3)
    # The abstention has a gold label but no verdict, so it is not a scored row.
    assert sets["june_cleaned"]["gold_rows"] == 5
    assert sets["harvest_r1"]["gold_rows"] == 3


def flip_pred(rows):
    rows[1]["pred"] = 1  # june old, (0, b): the harness said dead
    return rows


def flip_edge(rows):
    rows[2]["judge_verdict"] = "dead"  # no gold, so only the row check can see it
    return rows


def flip_gold(rows):
    rows[0]["gold"] = 0
    return rows


@pytest.mark.parametrize("name, change, set_name, field", [
    ("june_calls.jsonl", flip_pred, "june_old", "disagree"),
    ("edges.jsonl", flip_edge, "harvest_r1", "disagree"),
    ("june_calls.jsonl", flip_gold, "june_old", "gold_mismatch"),
    ("edges.jsonl", lambda rows: rows[:-1], "harvest_r1", "extra"),
    ("edges.jsonl", lambda rows: rows + [{"chain_signature": "z",
                                          "judge_verdict": "dead"}],
     "harvest_r1", "missing"),
], ids=["june-verdict", "harvest-verdict", "june-gold", "extra-row", "missing-row"])
def test_one_differing_row_fails_the_run(files, name, change, set_name, field):
    edit(files / name, change)
    code, sets = run_compare(files)
    assert code == 1
    assert sets[set_name][field] == 1
    assert [n for n, s in sets.items() if not s["ok"]] == [set_name]


def test_a_june_kappa_that_differs_from_the_saved_result_fails(files):
    (files / "result_cleaned.json").write_text(json.dumps({"kappa": 0.62}))
    code, sets = run_compare(files)
    assert code == 1
    assert [n for n, s in sets.items() if not s["ok"]] == ["june_cleaned"]


def test_a_prompt_that_no_longer_matches_is_a_disagreement(files):
    edit(files / "june_old.jsonl",
         lambda rows: [{**rows[0], "input": rows[0]["input"] + " "}, *rows[1:]])
    code, sets = run_compare(files)
    assert code == 1
    assert (sets["june_old"]["disagree"], sets["june_old"]["cache_miss"]) == (1, 1)
