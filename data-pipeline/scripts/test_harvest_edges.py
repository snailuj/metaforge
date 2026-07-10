"""Endpoint judge-harvest (Block 3 step 1) — corpus -> judged edge rows.

No network: the judge is stubbed. Covers resume-idempotency, the hard cost
cap, provenance fields, and signature dedupe."""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import harvest_edges as he


def _chain(sig_char: str, topic: str, vehicle: str) -> dict:
    return {
        "schema_version": "chain.v2", "chain_signature": sig_char * 64,
        "topic": topic, "topic_synset_id": "10",
        "vehicle": vehicle, "vehicle_synset_id": "20",
        "proposer": "sonnet_v1", "round": 1,
        "chain": [
            {"phrase": topic, "head": topic, "synset_id": "10", "gloss": "g1"},
            {"phrase": vehicle, "head": vehicle, "synset_id": "20", "gloss": "g2"},
        ],
    }


def _corpus_file(tmp_path, chains, name="chains_v2.jsonl"):
    p = tmp_path / name
    p.write_text("".join(json.dumps(c) + "\n" for c in chains))
    return str(p)


def test_edge_row_carries_verdict_and_provenance():
    row = he.edge_row(_chain("a", "grief", "scar"), 1,
                      model="anthropic/claude-sonnet-4.6",
                      persona_version="v6", few_shot_seed=0, run="r1")
    assert row["chain_signature"] == "a" * 64
    assert row["judge_verdict"] == "live"
    assert row["judge_model"] == "anthropic/claude-sonnet-4.6"
    assert row["persona_version"] == "v6"
    assert row["few_shot_seed"] == 0
    assert row["scored_at_run"] == "r1"
    assert row["vehicle_node_ref"] == "syn:20"
    dead = he.edge_row(_chain("b", "x", "y"), 0, model="m",
                       persona_version="v6", few_shot_seed=0, run="r1")
    assert dead["judge_verdict"] == "dead"


def test_load_corpus_dedupes_by_signature(tmp_path):
    a, b = _chain("a", "grief", "scar"), _chain("a", "grief", "scar")
    c = _chain("c", "awe", "glacier")
    p1 = _corpus_file(tmp_path, [a, c], "one_v2.jsonl")
    p2 = _corpus_file(tmp_path, [b], "two_v2.jsonl")
    chains = he.load_corpus([p1, p2])
    assert len(chains) == 2


def test_harvest_skips_already_scored_and_appends(tmp_path):
    chains = [_chain("a", "grief", "scar"), _chain("b", "awe", "glacier")]
    out = tmp_path / "edges.jsonl"
    out.write_text(json.dumps(
        he.edge_row(chains[0], 1, model="m", persona_version="v6",
                    few_shot_seed=0, run="r0")) + "\n")
    calls = []

    def judge(few, row):
        calls.append(row["topic"])
        return 0

    stats = he.harvest(chains, judge, few_shot=[], out_path=str(out),
                       cost_cap_usd=10.0, est_cost_per_call=0.01,
                       model="m", persona_version="v6", few_shot_seed=0, run="r1")
    lines = [json.loads(l) for l in out.read_text().splitlines()]
    assert calls == ["awe"]                      # chain "a" skipped (resume)
    assert len(lines) == 2
    assert stats["scored"] == 1 and stats["skipped"] == 1
    assert lines[1]["judge_verdict"] == "dead"


def test_harvest_stops_at_cost_cap(tmp_path):
    chains = [_chain(c, f"t{c}", f"v{c}") for c in "abcdef"]
    out = tmp_path / "edges.jsonl"
    stats = he.harvest(chains, lambda few, row: 1, few_shot=[],
                       out_path=str(out), cost_cap_usd=0.03,
                       est_cost_per_call=0.01, model="m",
                       persona_version="v6", few_shot_seed=0, run="r1")
    # 0.01/call, cap 0.03 -> exactly 3 calls, clean stop, capped flag set
    assert stats["scored"] == 3 and stats["capped"] is True
    assert len(out.read_text().splitlines()) == 3


def test_harvest_judge_error_recorded_not_fatal(tmp_path):
    chains = [_chain("a", "grief", "scar"), _chain("b", "awe", "glacier")]
    out = tmp_path / "edges.jsonl"

    def judge(few, row):
        if row["topic"] == "grief":
            raise RuntimeError("transient")
        return 1

    stats = he.harvest(chains, judge, few_shot=[], out_path=str(out),
                       cost_cap_usd=1.0, est_cost_per_call=0.01, model="m",
                       persona_version="v6", few_shot_seed=0, run="r1")
    lines = [json.loads(l) for l in out.read_text().splitlines()]
    # errored chain is NOT written (retryable on resume); the other is scored
    assert stats["errors"] == 1 and stats["scored"] == 1
    assert [l["topic"] for l in lines] == ["awe"]
