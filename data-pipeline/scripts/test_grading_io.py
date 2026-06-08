"""Tests for grading_io — resolved-verdict loader (v1+v2, supersede, latest-wins)."""

import json

import grading_io


def _write_jsonl(path, records):
    path.write_text("\n".join(json.dumps(r) for r in records) + "\n", encoding="utf-8")


def _v1(ts, sig, label, *, topic="anxiety", tsid="72810", supersedes=None):
    return {
        "schema_version": "judgement.v1",
        "ts": ts,
        "topic": topic,
        "topic_synset_id": tsid,
        "vehicle": "swarm",
        "vehicle_synset_id": "75829",
        "chain_signature": sig,
        "label": label,
        "confidence": "high",
        "supersedes_ts": supersedes,
    }


def _v2(ts, sig, metaphor, *, topic="anchor", tsid="60100", supersedes=None):
    return {
        "schema_version": "judgement.v2",
        "ts": ts,
        "topic": topic,
        "topic_synset_id": tsid,
        "vehicle": "tether",
        "vehicle_synset_id": "44444",
        "chain_signature": sig,
        "linkage": "good",
        "metaphor": metaphor,
        "tiers": [],
        "confidence": "high",
        "supersedes_ts": supersedes,
    }


def test_load_verdicts_dedups_by_signature_latest_wins(tmp_path):
    p = tmp_path / "v.jsonl"
    _write_jsonl(p, [
        _v1("2026-05-30T10:00:00+00:00", "sigA", "dead"),
        _v1("2026-05-30T11:00:00+00:00", "sigA", "live"),  # later regrade, same sig
    ])
    resolved = grading_io.load_verdicts(str(p))
    assert len(resolved) == 1
    assert resolved[0]["label"] == "live"


def test_load_verdicts_drops_superseded(tmp_path):
    p = tmp_path / "v.jsonl"
    _write_jsonl(p, [
        _v1("2026-05-30T10:00:00+00:00", "sigA", "dead"),
        _v1("2026-05-30T11:00:00+00:00", "sigB", "live",
            supersedes="2026-05-30T10:00:00+00:00"),  # supersedes the first by ts
    ])
    resolved = grading_io.load_verdicts(str(p))
    assert len(resolved) == 1
    assert resolved[0]["chain_signature"] == "sigB"


def test_load_verdicts_tolerates_blank_and_malformed(tmp_path):
    p = tmp_path / "v.jsonl"
    p.write_text(
        json.dumps(_v1("2026-05-30T10:00:00+00:00", "sigA", "live")) + "\n"
        + "\n"  # blank
        + "{not valid json\n"  # malformed
        + json.dumps(_v2("2026-05-30T12:00:00+00:00", "sigB", "dead")) + "\n",
        encoding="utf-8",
    )
    resolved = grading_io.load_verdicts(str(p))
    assert len(resolved) == 2


def test_binary_label_v1_maps_label():
    assert grading_io.binary_label(_v1("t", "s", "live")) == "live"
    assert grading_io.binary_label(_v1("t", "s", "dead")) == "dead"
    assert grading_io.binary_label(_v1("t", "s", "bad_path")) is None
    assert grading_io.binary_label(_v1("t", "s", "irrelevant")) is None


def test_binary_label_v2_maps_metaphor():
    assert grading_io.binary_label(_v2("t", "s", "live")) == "live"
    assert grading_io.binary_label(_v2("t", "s", "dead")) == "dead"
    assert grading_io.binary_label(_v2("t", "s", "irrelevant")) is None


def test_usable_pairs_filters_to_binary_and_attaches_y(tmp_path):
    p = tmp_path / "v.jsonl"
    _write_jsonl(p, [
        _v1("2026-05-30T10:00:00+00:00", "sigA", "live"),
        _v2("2026-05-30T11:00:00+00:00", "sigB", "dead"),
        _v2("2026-05-30T12:00:00+00:00", "sigC", "irrelevant"),  # excluded
    ])
    pairs = grading_io.usable_pairs(str(p))
    assert len(pairs) == 2
    by_sig = {r["chain_signature"]: r for r in pairs}
    assert by_sig["sigA"]["y"] == 1 and by_sig["sigA"]["label"] == "live"
    assert by_sig["sigB"]["y"] == 0 and by_sig["sigB"]["label"] == "dead"
    # carries grouping + identity fields downstream code relies on
    for r in pairs:
        assert {"topic", "topic_synset_id", "vehicle_synset_id", "chain_signature"} <= r.keys()


def test_usable_pairs_on_real_corpus_meets_floor():
    """Smoke guard against pointing at the stale 13-line main-checkout copy.

    Structural invariants only (counts grow as grading continues) — not pinned totals.
    """
    real = grading_io.DEFAULT_VERDICTS_PATH
    pairs = grading_io.usable_pairs(real)
    assert len(pairs) >= 50, f"only {len(pairs)} usable pairs — wrong/stale verdicts file?"
    assert all(r["y"] in (0, 1) for r in pairs)
    assert len({r["topic_synset_id"] for r in pairs}) >= 10
