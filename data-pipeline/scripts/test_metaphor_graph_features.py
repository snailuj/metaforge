"""Characterisation tests for metaphor_graph_features (the curated-path signal).

Locks the feature-builder behaviour so the instrument can be re-run safely as
the graded corpus grows. Path geometry is asserted against the production
centroid primitives (no drift).
"""

import json
import sqlite3
import struct

import pytest

import metaphor_graph_features as mg


def _pack(vec):
    return struct.pack(f"{len(vec)}f", *vec)


def _db():
    conn = sqlite3.connect(":memory:")
    conn.executescript(
        """
        CREATE TABLE synset_centroids (synset_id TEXT PRIMARY KEY, centroid BLOB, property_count INTEGER);
        CREATE TABLE synset_concreteness (synset_id TEXT PRIMARY KEY, score REAL NOT NULL, source TEXT NOT NULL);
        """
    )
    # T - A - B - V along orthogonal-ish axes so hop distances are well-defined
    for sid, vec in [("T", [1, 0, 0, 0]), ("A", [1, 1, 0, 0]), ("B", [0, 1, 1, 0]), ("V", [0, 0, 1, 1])]:
        conn.execute("INSERT INTO synset_centroids VALUES (?,?,?)", (sid, _pack(vec), 2))
    for sid, c in [("T", 2.0), ("A", 4.0), ("B", 3.0), ("V", 4.5)]:
        conn.execute("INSERT INTO synset_concreteness VALUES (?,?,?)", (sid, c, "test"))
    # NOCENT has concreteness but no centroid
    conn.execute("INSERT INTO synset_concreteness VALUES ('NOCENT', 3.0, 'test')")
    conn.commit()
    return conn


def _chain(sig, ids):
    return {"chain_signature": sig, "chain": [{"synset_id": i} for i in ids]}


def test_index_chains_dedups_and_skips_empty(tmp_path):
    p = tmp_path / "c.jsonl"
    p.write_text("\n".join(json.dumps(r) for r in [
        _chain("s1", ["T", "A", "V"]),
        _chain("s1", ["T", "B", "V"]),   # duplicate sig → first wins
        {"chain_signature": "s2", "chain": []},  # empty chain skipped
    ]) + "\n", encoding="utf-8")
    idx = mg.index_chains([str(p)])
    assert set(idx) == {"s1"}
    assert [s["synset_id"] for s in idx["s1"]["chain"]] == ["T", "A", "V"]


def test_build_degree_index_is_symmetric_over_edges():
    matched = [(None, _chain("s1", ["T", "A", "V"])), (None, _chain("s2", ["T", "B", "V"]))]
    deg = mg.build_degree_index(matched)
    # T-A, A-V, T-B, B-V  → T:{A,B}=2, V:{A,B}=2, A:{T,V}=2, B:{T,V}=2
    assert deg == {"T": 2, "A": 2, "B": 2, "V": 2}


def test_chain_features_geometry_matches_primitives():
    conn = _db()
    from evaluate_cascade import _centroid, _cosine_distance
    ns = ["T", "A", "B", "V"]
    hops = [_cosine_distance(_centroid(conn, a), _centroid(conn, b)) for a, b in zip(ns, ns[1:])]
    feats = mg.chain_features(conn, _chain("s", ns), {"T": 3, "V": 1, "A": 2, "B": 2})
    assert feats["n_hops"] == 3
    assert feats["max_hop_cos"] == pytest.approx(max(hops))
    assert feats["mean_hop_cos"] == pytest.approx(sum(hops) / len(hops))
    assert feats["path_total_cos"] == pytest.approx(sum(hops))
    assert feats["endpoint_cos_dist"] == pytest.approx(_cosine_distance(_centroid(conn, "T"), _centroid(conn, "V")))
    assert feats["topic_degree"] == 3 and feats["vehicle_degree"] == 1
    assert feats["inter_max_degree"] == 2          # max over A,B
    assert feats["inter_mean_concreteness"] == pytest.approx((4.0 + 3.0) / 2)


def test_chain_features_handles_missing_centroid():
    conn = _db()
    feats = mg.chain_features(conn, _chain("s", ["T", "NOCENT", "V"]), {})
    # one hop (T-NOCENT) and (NOCENT-V) both unusable → no hop geometry
    assert feats["max_hop_cos"] is None
    assert feats["path_total_cos"] is None
    assert feats["n_hops"] == 2                     # structural hop count still defined
    assert feats["inter_mean_concreteness"] == pytest.approx(3.0)  # concreteness present


def test_build_dataset_joins_and_labels(tmp_path):
    conn = _db()
    chains = tmp_path / "c.jsonl"
    chains.write_text(json.dumps(_chain("sigL", ["T", "A", "V"])) + "\n", encoding="utf-8")
    verdicts = tmp_path / "v.jsonl"
    verdicts.write_text("\n".join(json.dumps(r) for r in [
        {"schema_version": "judgement.v1", "ts": "2026-06-01T00:00:00+00:00",
         "topic": "tt", "topic_synset_id": "T", "vehicle": "vv", "vehicle_synset_id": "V",
         "chain_signature": "sigL", "label": "live", "supersedes_ts": None},
        {"schema_version": "judgement.v1", "ts": "2026-06-01T00:01:00+00:00",
         "topic": "tt", "topic_synset_id": "T", "vehicle": "x", "vehicle_synset_id": "X",
         "chain_signature": "no_chain", "label": "dead", "supersedes_ts": None},  # no matching chain
    ]) + "\n", encoding="utf-8")
    ds = mg.build_dataset(conn, str(verdicts), [str(chains)])
    assert len(ds["rows"]) == 1                     # only the matched chain
    assert ds["rows"][0]["y"] == 1
    assert ds["rows"][0]["topic_synset_id"] == "T"
