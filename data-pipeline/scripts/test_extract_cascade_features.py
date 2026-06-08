"""Tests for extract_cascade_features.

Strategy: the extractor must REUSE the production cascade primitives so there
is zero formula drift. Tests assert returned features equal the value produced
by calling those primitives directly (imported here), rather than hand-computed
constants that could silently diverge from production.
"""

import json
import sqlite3
import struct

import pytest

import extract_cascade_features as ex
from evaluate_aptness import SCORING_FNS, _get_properties


def _pack(vec):
    return struct.pack(f"{len(vec)}f", *vec)


def _build_db() -> sqlite3.Connection:
    """In-memory DB carrying the schema slice the extractor reads.

    T = abstract topic (conc 2.0); V = concrete vehicle (conc 4.5); they share
    cluster 1. V2 has no centroid; NP has no curated properties.
    """
    conn = sqlite3.connect(":memory:")
    conn.executescript(
        """
        CREATE TABLE synsets (
            synset_id TEXT PRIMARY KEY, pos TEXT, definition TEXT, domainid INTEGER
        );
        CREATE TABLE synset_properties_curated (
            synset_id TEXT NOT NULL, vocab_id INTEGER NOT NULL, cluster_id INTEGER NOT NULL,
            snap_method TEXT NOT NULL, snap_score REAL, salience_sum REAL NOT NULL DEFAULT 1.0,
            PRIMARY KEY (synset_id, cluster_id)
        );
        CREATE TABLE synset_concreteness (
            synset_id TEXT PRIMARY KEY, score REAL NOT NULL, source TEXT NOT NULL
        );
        CREATE TABLE synset_centroids (
            synset_id TEXT PRIMARY KEY, centroid BLOB, property_count INTEGER
        );
        CREATE TABLE vocab_clusters (
            vocab_id INTEGER PRIMARY KEY, cluster_id INTEGER NOT NULL,
            is_representative INTEGER DEFAULT 0, is_singleton INTEGER DEFAULT 0,
            dominant_type TEXT
        );
        CREATE TABLE property_antonyms (
            vocab_id_a INTEGER NOT NULL, vocab_id_b INTEGER NOT NULL
        );
        """
    )
    conn.executescript(
        """
        INSERT INTO synsets (synset_id, pos) VALUES
            ('T','n'),('V','n'),('V2','n'),('NP','n');
        INSERT INTO synset_properties_curated VALUES
            ('T', 10, 1, 'exact', 1.0, 0.9),
            ('T', 11, 2, 'exact', 1.0, 0.6),
            ('V', 20, 1, 'exact', 1.0, 0.85),
            ('V', 21, 3, 'exact', 1.0, 0.7),
            ('V2',22, 1, 'exact', 1.0, 0.5),
            ('V2',23, 4, 'exact', 1.0, 0.5);
        INSERT INTO synset_concreteness (synset_id, score, source) VALUES
            ('T', 2.0, 'brysbaert'),
            ('V', 4.5, 'brysbaert'),
            ('V2',4.0, 'brysbaert'),
            ('NP',3.0, 'brysbaert');
        -- vocab_clusters: cluster 1 = sensorimotor, cluster 3 = functional,
        -- cluster 2 = 'other' (excluded), cluster 4 = NULL (excluded)
        INSERT INTO vocab_clusters (vocab_id, cluster_id, dominant_type) VALUES
            (10, 1, 'sensorimotor'),
            (11, 2, 'other'),
            (20, 1, 'sensorimotor'),
            (21, 3, 'functional'),
            (22, 1, 'sensorimotor'),
            (23, 4, NULL);
        -- an antonym between a T vocab (11) and a V vocab (21)
        INSERT INTO property_antonyms (vocab_id_a, vocab_id_b) VALUES (11, 21);
        """
    )
    # centroids: T and V present (4-dim); V2 intentionally absent → no cosine
    conn.execute("INSERT INTO synset_centroids VALUES (?,?,?)", ("T", _pack([1.0, 0.0, 0.0, 0.0]), 2))
    conn.execute("INSERT INTO synset_centroids VALUES (?,?,?)", ("V", _pack([1.0, 1.0, 0.0, 0.0]), 2))
    conn.commit()
    return conn


@pytest.fixture
def db():
    conn = _build_db()
    yield conn
    conn.close()


def test_tier0_overlap_and_counts(db):
    f = ex.extract_pair_features(db, "T", "V")
    assert f["shared_props_count"] == 1          # cluster 1 only
    assert f["topic_props_count"] == 2
    assert f["vehicle_props_count"] == 2
    assert f["jaccard_raw"] == pytest.approx(1 / 3)   # |{1}| / |{1,2,3}|
    assert f["salience_sum_shared"] == pytest.approx(min(0.9, 0.85))


def test_concreteness_and_gate(db):
    f = ex.extract_pair_features(db, "T", "V")
    assert f["topic_concreteness"] == pytest.approx(2.0)
    assert f["vehicle_concreteness"] == pytest.approx(4.5)
    assert f["signed_delta"] == pytest.approx(2.5)
    assert f["gate_passed"] == 1                  # 2.5 >= threshold 1.0


def test_ortony_matches_production_scorer(db):
    pa, pb = _get_properties(db, "T"), _get_properties(db, "V")
    expected = SCORING_FNS["jaccard_salience"](pa, pb)
    f = ex.extract_pair_features(db, "T", "V")
    assert f["ortony_score"] == pytest.approx(expected)


def test_cosine_and_rerank_match_primitives(db):
    from evaluate_cascade import _centroid, _cosine_distance, _re_rank_bonus
    d = _cosine_distance(_centroid(db, "T"), _centroid(db, "V"))
    f = ex.extract_pair_features(db, "T", "V")
    assert f["cosine_distance"] == pytest.approx(d)
    assert f["re_rank_bonus"] == pytest.approx(
        _re_rank_bonus(d, ex.PROD_CONFIG.d_cap, ex.PROD_CONFIG.rerank_exponent)
    )


def test_missing_centroid_yields_none_cosine(db):
    f = ex.extract_pair_features(db, "T", "V2")  # V2 has no centroid row
    assert f["cosine_distance"] is None
    assert f["re_rank_bonus"] is None
    # but tier-0 features still resolve
    assert f["shared_props_count"] == 1


def test_no_properties_pair(db):
    f = ex.extract_pair_features(db, "T", "NP")   # NP has no curated props
    assert f["ortony_score"] is None
    assert f["shared_props_count"] == 0
    assert f["vehicle_props_count"] == 0
    assert f["cascade_status"] == "no_properties"


def test_type_diversity_and_contrast(db):
    # T∪V share only cluster 1 (sensorimotor) → distinct relevant types in the
    # *overlap* is 1 → bonus max(0,1-1)/5 == 0.0
    f = ex.extract_pair_features(db, "T", "V")
    assert f["type_diversity_bonus"] == pytest.approx(0.0)
    # antonym (11,21) spans T and V → contrast 1
    assert f["contrast_count"] == 1


def test_cascade_score_prod_equals_production_final(db):
    from evaluate_cascade import evaluate_cascade_pair
    expected = evaluate_cascade_pair(db, "T", "V", ex.PROD_CONFIG).final_score
    f = ex.extract_pair_features(db, "T", "V")
    assert f["cascade_score_prod"] == pytest.approx(expected)


def test_feature_order_keys_present(db):
    f = ex.extract_pair_features(db, "T", "V")
    for key in ex.FEATURE_ORDER:
        assert key in f, f"missing feature {key}"


def test_build_dataset_drops_unresolvable_and_labels(db, tmp_path):
    verdicts = tmp_path / "v.jsonl"
    recs = [
        {"schema_version": "judgement.v1", "ts": "2026-05-30T10:00:00+00:00",
         "topic": "tt", "topic_synset_id": "T", "vehicle": "vv", "vehicle_synset_id": "V",
         "chain_signature": "s1", "label": "live", "supersedes_ts": None},
        {"schema_version": "judgement.v1", "ts": "2026-05-30T11:00:00+00:00",
         "topic": "tt", "topic_synset_id": "T", "vehicle": "nn", "vehicle_synset_id": "",
         "chain_signature": "s2", "label": "dead", "supersedes_ts": None},  # unresolvable
    ]
    verdicts.write_text("\n".join(json.dumps(r) for r in recs) + "\n", encoding="utf-8")

    ds = ex.build_dataset(db, str(verdicts))
    assert ds["n_live"] == 1 and ds["n_dead"] == 0
    assert ds["attrition"]["unresolvable"] == 1
    assert len(ds["rows"]) == 1
    row = ds["rows"][0]
    assert row["y"] == 1
    assert row["topic_synset_id"] == "T"
    assert "ortony_score" in row
