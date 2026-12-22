import json

import numpy as np
import pytest

from build import CASCADE_FEATURES
from features import FREQUENCY_FEATURES, PATH_FEATURES, TAXONOMY_FEATURES
from score import MODELS, check_against_saved, coverage, main, merge


def test_the_models_are_the_cascade_plus_one_family_and_then_all():
    assert list(MODELS) == ["Baseline", "Path-Geometry", "Taxonomy-Distance",
                            "Word-Frequency", "All-Families"]
    assert MODELS["Baseline"] == CASCADE_FEATURES
    assert MODELS["Path-Geometry"] == CASCADE_FEATURES + PATH_FEATURES
    assert MODELS["Taxonomy-Distance"] == CASCADE_FEATURES + TAXONOMY_FEATURES
    assert MODELS["Word-Frequency"] == CASCADE_FEATURES + FREQUENCY_FEATURES
    assert MODELS["All-Families"] == (CASCADE_FEATURES + PATH_FEATURES
                                      + TAXONOMY_FEATURES + FREQUENCY_FEATURES)


def test_merge_adds_family_columns_to_the_matching_pair():
    pairs = [{"set": "train", "chain_signature": "s", "y": 0},
             {"set": "gold", "chain_signature": "s", "y": 1}]
    family = [{"set": "gold", "chain_signature": "s", "n_hops": 5},
              {"set": "train", "chain_signature": "s", "n_hops": 3}]
    assert [r["n_hops"] for r in merge(pairs, [family])] == [3, 5]


def test_merge_refuses_a_pair_missing_from_a_family_file():
    with pytest.raises(KeyError):
        merge([{"set": "gold", "chain_signature": "s"}], [[]])


def test_coverage_counts_present_pairs_and_splits_the_geometry_join():
    rows = [{"set": "train", "chain_signature": "a", "join": "signature"},
            {"set": "gold", "chain_signature": "b", "join": "pair"},
            {"set": "gold", "chain_signature": "c", "join": "none"},
            {"set": "gold", "chain_signature": "d", "join": "signature"},
            {"set": "train", "chain_signature": "dropped", "join": "none"}]
    kept = {("train", "a"), ("gold", "b"), ("gold", "c"), ("gold", "d")}
    got = coverage("path_geometry", rows, kept)
    assert got == {"train": {"covered": 1, "of": 1, "join": {"signature": 1}},
                   "gold": {"covered": 2, "of": 3,
                            "join": {"none": 1, "pair": 1, "signature": 1}}}


def test_saved_scores_that_differ_are_refused():
    rows = [{"chain_signature": "a"}, {"chain_signature": "b"}]
    saved = [{"chain_signature": "b", "score": 0.7}, {"chain_signature": "a", "score": 0.2}]
    assert check_against_saved(rows, [0.2, 0.7], saved) == 0.0
    with pytest.raises(ValueError):
        check_against_saved(rows, [0.2, 0.71], saved)
    with pytest.raises(ValueError):
        check_against_saved(rows[:1], [0.2], saved)


def _write(path, rows):
    path.write_text("".join(json.dumps(r) + "\n" for r in rows))


def test_cli_scores_every_model_from_the_saved_files(tmp_path, capsys):
    rng = np.random.default_rng(4)
    pairs, families = [], {"path_geometry": [], "taxonomy_distance": [], "word_frequency": []}
    for i in range(200):
        which = "train" if i < 150 else "gold"
        topic = f"{which}{i % 25}" if i != 0 else "gold1"  # row 0 shares a gold topic
        y = int(rng.random() < 0.5)
        key = {"set": which, "chain_signature": f"c{i}"}
        pairs.append({**key, "y": y, "topic": topic, "topic_synset_id": topic,
                      **{n: rng.normal() for n in CASCADE_FEATURES}})
        families["path_geometry"].append(
            {**key, "join": "signature", **{n: y * 2 + rng.normal() for n in PATH_FEATURES}})
        families["taxonomy_distance"].append(
            {**key, "wordnet": ["a", "b"], **{n: rng.normal() for n in TAXONOMY_FEATURES}})
        families["word_frequency"].append(
            {**key, **{n: 1 + rng.random() for n in FREQUENCY_FEATURES}})
    _write(tmp_path / "stage4_rows.jsonl", pairs)
    for name, rows in families.items():
        _write(tmp_path / f"stage4_features_{name}.jsonl", rows)

    assert main(["--data", str(tmp_path)]) == 0

    figures = json.loads((tmp_path / "stage4_figures.json").read_text())
    scores = [json.loads(line) for line in (tmp_path / "stage4_scores.jsonl").open()]
    out = capsys.readouterr().out
    assert figures["n_train"] == 149 and figures["n_gold"] == 50
    assert len(scores) == 50
    assert list(scores[0]["scores"]) == ["Baseline-Fixed-C1", *MODELS]
    assert figures["models"]["Path-Geometry"]["verdict"] == "PASS"
    assert figures["models"]["Path-Geometry"]["diff"] > 0.2
    assert "verdict" not in figures["models"]["All-Families"]
    assert figures["models"]["Baseline"]["diff"] == 0.0
    assert "PASSMARK Family-Beats-Baseline Path-Geometry: PASS" in out
    assert "PASSMARK Family-Beats-Baseline All-Families" not in out


def test_cli_stops_when_the_saved_19_dec_scores_do_not_match(tmp_path):
    pairs = [{"set": "train" if i < 40 else "gold", "chain_signature": f"c{i}", "y": i % 2,
              "topic": f"t{i}", "topic_synset_id": f"t{i}",
              **{n: float(i % (3 + j)) for j, n in enumerate(CASCADE_FEATURES)}}
             for i in range(46)]
    _write(tmp_path / "stage4_rows.jsonl", pairs)
    for stem in ("path_geometry", "taxonomy_distance", "word_frequency"):
        _write(tmp_path / f"stage4_features_{stem}.jsonl",
               [{"set": p["set"], "chain_signature": p["chain_signature"], "join": "none",
                 "wordnet": [None, None], "topic_zipf": 1.0, "vehicle_zipf": 1.0} for p in pairs])
    _write(tmp_path / "saved.jsonl",
           [{"chain_signature": p["chain_signature"], "score": 0.123} for p in pairs[40:]])
    with pytest.raises(ValueError, match="differs from the saved"):
        main(["--data", str(tmp_path), "--saved", str(tmp_path / "saved.jsonl")])
