"""Guards for the one model that can score the Stage 5 pairs: it never trains
on a Stage 5 topic, and its saved scores are what a fresh fit gives."""
import json
import math
from pathlib import Path

import pytest

import model_scores as ms

DATA = Path(__file__).resolve().parent.parent / "data"


def test_detour_is_path_over_endpoint_and_missing_without_both():
    g = {"max_hop_cos": .4, "mean_hop_cos": .3, "min_hop_cos": .2, "std_hop_cos": .1,
         "n_hops": 3, "path_total_cos": .9, "endpoint_cos_dist": .3}
    row = ms.path_features(g)
    assert list(row) == ms.PATH_FEATURES
    assert math.isclose(row["detour_ratio"], 3.0)
    assert row["n_hops"] == 3 and row["min_hop_cos"] == .2
    assert ms.path_features({**g, "endpoint_cos_dist": 0})["detour_ratio"] is None
    assert ms.path_features(None) == dict.fromkeys(ms.PATH_FEATURES)


def test_training_drops_every_stage5_topic_by_id_and_by_word():
    labels = [{"chain_signature": "a", "topic": "grief", "topic_synset_id": "1", "y": 1},
              {"chain_signature": "b", "topic": "Grief", "topic_synset_id": "2", "y": 0},
              {"chain_signature": "c", "topic": "anger", "topic_synset_id": "3", "y": 0},
              {"chain_signature": "d", "topic": "hope", "topic_synset_id": "4", "y": 1}]
    pairs = [{"topic": {"word": "grief", "id": "9"}}, {"topic": {"word": "calm", "id": "3"}}]
    kept = ms.training_rows(labels, pairs)
    assert [r["chain_signature"] for r in kept] == ["d"]
    assert len(ms.training_rows(labels, [])) == 4  # the filter is what removes them


@pytest.mark.skipif(not (DATA / "stage5_model_scores.jsonl").exists(), reason="scores not written yet")
def test_saved_scores_cover_every_pair_once_and_match_a_fresh_fit():
    pairs = [json.loads(l) for l in (DATA / "stage5_pairs.jsonl").read_text().splitlines()]
    saved = (DATA / "stage5_model_scores.jsonl").read_text()
    rows = [json.loads(l) for l in saved.splitlines()]
    assert sorted(r["pair_id"] for r in rows) == sorted(p["pair_id"] for p in pairs)
    assert all(0 < r["score"] < 1 and r["model"] == "Path-Geometry" for r in rows)
    fresh, _ = ms.build()
    assert fresh == saved
