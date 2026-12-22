"""Rule: the letter or number a reader sees beside a sense is the one we store."""
import json
import re
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import labels  # noqa: E402
import run_chooser  # noqa: E402
import score  # noqa: E402
from make_sheets import render  # noqa: E402

SENSES = [{"synset_id": str(n), "pos": "n", "definition": f"meaning {n}"} for n in range(30)]
ITEM = {"id": "x", "chain": ["t", "old wound", "v"], "step": 1, "phrase": "old wound",
        "head": "wound", "gloss": "g", "candidates": SENSES}


def test_every_letter_on_a_sheet_imports_as_the_sense_printed_beside_it(tmp_path):
    for sense in SENSES:
        letter = re.search(rf"(\w+)\. \(n\) {sense['definition']}$", render(ITEM), re.M).group(1)
        (tmp_path / "s.jsonl").write_text(
            json.dumps({"id": "x", "fit": [letter], "modifier": "picks"}))
        assert labels.import_labels(tmp_path, {"x": ITEM})[0]["fit"] == [sense["synset_id"]]


def write(path, rows):
    path.write_text("".join(json.dumps(r) + "\n" for r in rows))


@pytest.fixture
def data(tmp_path, monkeypatch):
    """Two topics. Step x: today wrong, chooser right. Step y: the other way round.
    Step z sits in another part and is wrong both times."""
    monkeypatch.setattr(labels, "DATA", tmp_path)
    monkeypatch.setattr(score, "DATA", tmp_path)
    items = [{**ITEM, "id": i, "part": p, "topic_synset_id": i} for i, p in
             (("x", "held_out"), ("y", "held_out"), ("z", "work"))]
    write(tmp_path / "items.jsonl", items)
    for name in "ab":
        write(tmp_path / f"labels_{name}.jsonl",
              [{"id": i, "fit": ["1"], "modifier": "picks"} for i in "xyz"])
    write(tmp_path / "labels_c.jsonl", [])
    write(tmp_path / "today.jsonl", [{"id": i, "synset_id": s} for i, s in zip("xyz", "212")])
    write(tmp_path / "picks_p.jsonl", [{"id": i, "synset_id": s} for i, s in zip("xyz", "122")])
    return tmp_path


def test_the_report_keeps_before_after_and_the_parts_apart(data):
    got = score.report("p", ["held_out"])
    assert got["counts"] == {"right_both": 0, "fixed": 1, "broken": 1, "wrong_both": 0}
    assert score.report("p", ["work"])["counts"]["wrong_both"] == 1
    write(data / "picks_p.jsonl", [{"id": i, "synset_id": "1"} for i in "xyz"])
    got = score.report("p", ["held_out"])
    assert got["rates"]["picks_before"] == 0.5 and got["rates"]["picks_after"] == 0


def test_the_owner_report_scores_the_last_step(data):
    chain = [{"phrase": p, "synset_id": "9"} for p in "tmv"]
    write(data / "owner_checks.jsonl", [{"chain_signature": "s", "want": "1", "today": "2",
                                         "record": {"topic": "t", "chain": chain}}])
    write(data / "picks_owner.jsonl", [{"chain_signature": "s", "step": 1, "synset_id": "5"},
                                       {"chain_signature": "s", "step": 2, "synset_id": "1"}])
    assert score.owner_report()["counts"]["fixed"] == 1


def test_a_collected_answer_lands_on_the_step_it_was_given_for(data, monkeypatch):
    steps = [{"id": i, "sig": "s", "index": n, "old": None, "phrase": "p", "senses": SENSES}
             for n, i in enumerate("xyz", start=1)]
    monkeypatch.setattr(run_chooser, "batches", lambda *a: [("b", steps)])
    monkeypatch.setattr(run_chooser, "HERE", data)
    (data / "data").mkdir()
    (data / "b.reply.json").write_text(json.dumps([{"step": n, "sense": n + 4} for n in (1, 2, 3)]))
    monkeypatch.setattr(sys, "argv", ["run_chooser.py", "collect", "stock", "db", str(data), "n"])
    run_chooser.main()
    rows = [json.loads(x) for x in (data / "data" / "picks_n.jsonl").read_text().splitlines()]
    assert {r["id"]: r["synset_id"] for r in rows} == {"x": "4", "y": "5", "z": "6"}
