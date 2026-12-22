"""Guards for scoring the owner's marks: it runs once, only on a complete set
of marks, and its figures match values worked out by hand."""
import json
import math

import pytest

import score_marks as sm

IDS = ["p1", "p2", "p3", "p4"]
SCORES = {"p1": 0.9, "p2": 0.8, "p3": 0.3, "p4": 0.1}
MARKS = {"p1": "live", "p2": "dead", "p3": "live", "p4": "dead"}


def _files(tmp_path, marks=None, shape="list"):
    pairs = tmp_path / "pairs.jsonl"
    pairs.write_text("".join(json.dumps({"pair_id": i, "topic": {"word": i}}) + "\n" for i in IDS))
    scores = tmp_path / "scores.jsonl"
    scores.write_text("".join(json.dumps({"pair_id": i, "model": "Path-Geometry", "score": s}) + "\n"
                              for i, s in SCORES.items()))
    rows = [{"pair_id": i, "mark": m, "at": "2026-12-28T03:00:00Z"} for i, m in (marks or MARKS).items()]
    if shape == "docs":
        body = {"docs": [{"id": r["pair_id"], "data": r} for r in rows]}
    elif shape == "paths":
        body = {"marks/" + r["pair_id"]: r for r in rows}
    else:
        body = rows
    marks_path = tmp_path / "marks.json"
    marks_path.write_text(json.dumps(body))
    return [str(marks_path), "--pairs", str(pairs), "--scores", str(scores),
            "--out", str(tmp_path / "result.json")]


def test_first_run_writes_the_result_and_a_second_run_refuses(tmp_path):
    argv = _files(tmp_path)
    out = tmp_path / "result.json"
    assert not out.exists()
    assert sm.main(argv) == 0
    first = out.read_text()
    assert json.loads(first)["n_marks"] == 4
    with pytest.raises(SystemExit) as stop:
        sm.main(argv)
    assert stop.value.code != 0
    assert out.read_text() == first


def test_incomplete_marks_stop_before_anything_is_written(tmp_path):
    argv = _files(tmp_path, marks={k: v for k, v in MARKS.items() if k != "p4"})
    with pytest.raises(SystemExit) as stop:
        sm.main(argv)
    assert stop.value.code != 0 and not (tmp_path / "result.json").exists()


@pytest.mark.parametrize("bad", [{**MARKS, "p9": "live"}, {**MARKS, "p2": "maybe"}])
def test_unknown_pair_or_mark_is_refused(tmp_path, bad):
    with pytest.raises(SystemExit):
        sm.main(_files(tmp_path, marks=bad))
    assert not (tmp_path / "result.json").exists()


@pytest.mark.parametrize("shape", ["list", "docs", "paths"])
def test_reads_a_download_or_a_db_dump(tmp_path, shape):
    assert sm.main(_files(tmp_path, shape=shape)) == 0
    assert json.loads((tmp_path / "result.json").read_text())["n_live"] == 2


def test_latest_mark_wins_when_a_pair_appears_twice():
    rows = [{"pair_id": "p1", "mark": "live", "at": "2026-12-28T03:00:00Z"},
            {"pair_id": "p1", "mark": "dead", "at": "2026-12-28T04:00:00Z"},
            {"pair_id": "p1", "mark": "live", "at": "2026-12-28T02:00:00Z"}]
    assert sm.collect_marks(rows) == {"p1": "dead"}


def test_wilson_interval_matches_hand_values():
    lo, hi = sm.wilson(30, 60)
    assert math.isclose(lo, 0.3773, abs_tol=1e-4) and math.isclose(hi, 0.6227, abs_tol=1e-4)
    lo, hi = sm.wilson(0, 10)
    assert lo == 0 and math.isclose(hi, 0.2775, abs_tol=1e-4)


def test_auc_matches_a_hand_count_and_its_interval_holds_it(tmp_path):
    # live scores 0.9, 0.3; dead 0.8, 0.1: 3 of 4 live-dead pairs ordered right
    assert sm.main(_files(tmp_path)) == 0
    res = json.loads((tmp_path / "result.json").read_text())
    auc = res["models"]["Path-Geometry"]
    assert math.isclose(auc["auc"], 0.75)
    assert auc["lo"] <= 0.75 <= auc["hi"] and auc["draws_used"] + auc["draws_skipped"] == 2000
    assert math.isclose(res["live_rate"], 0.5)


def test_one_class_marks_give_no_auc(tmp_path):
    assert sm.main(_files(tmp_path, marks=dict.fromkeys(IDS, "dead"))) == 0
    res = json.loads((tmp_path / "result.json").read_text())
    assert res["models"]["Path-Geometry"]["auc"] is None and res["live_rate"] == 0
