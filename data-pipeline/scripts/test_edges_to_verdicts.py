"""Adapter: judge-harvest edge rows -> judgement-shaped JSONL that
grading_io.usable_pairs accepts. Judge labels are supervision substrate —
the output is clearly judge-attributed and must NEVER be written into the
operator gold."""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import edges_to_verdicts as e2v
import grading_io


def _edge(sig_char: str, topic: str, vehicle: str, verdict: str) -> dict:
    return {"chain_signature": sig_char * 64, "topic": topic,
            "topic_synset_id": "10", "vehicle": vehicle,
            "vehicle_synset_id": "20", "vehicle_node_ref": "syn:20",
            "judge_verdict": verdict, "judge_model": "m",
            "persona_version": "v6", "few_shot_seed": 0, "scored_at_run": "r1"}


def test_adapted_rows_flow_through_usable_pairs(tmp_path):
    edges = tmp_path / "edges.jsonl"
    edges.write_text(json.dumps(_edge("a", "grief", "scar", "live")) + "\n"
                     + json.dumps(_edge("b", "awe", "glacier", "dead")) + "\n")
    out = tmp_path / "verdicts.jsonl"
    n = e2v.convert(str(edges), str(out))
    assert n == 2
    pairs = grading_io.usable_pairs(str(out))
    assert len(pairs) == 2
    by_topic = {p["topic"]: p for p in pairs}
    assert by_topic["grief"]["y"] == 1 and by_topic["awe"]["y"] == 0
    assert by_topic["grief"]["topic_synset_id"] == "10"
    # provenance survives on the raw records (judge-attributed, never operator)
    recs = [json.loads(l) for l in out.read_text().splitlines()]
    assert all(r["judged_by"].startswith("judge_") for r in recs)


def test_vec_vehicle_edges_are_skipped_with_count(tmp_path):
    vec = _edge("c", "nostalgia", "pressed flower", "live")
    vec["vehicle_synset_id"] = None
    vec["vehicle_node_ref"] = "vec:pressed_flower"
    edges = tmp_path / "edges.jsonl"
    edges.write_text(json.dumps(vec) + "\n")
    out = tmp_path / "verdicts.jsonl"
    # cascade features need a vehicle synset; vec: edges can't feed this
    # extractor yet — skip visibly, never fabricate a synset
    n = e2v.convert(str(edges), str(out))
    assert n == 0
    assert out.read_text() == ""
