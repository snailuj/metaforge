import json
from types import SimpleNamespace

from build import (COVERED, cascade_lookup, family_rows, pair_rows, read_jsonl,
                   read_training)
from features import PATH_FEATURES

CASCADE = [
    {"chain_signature": "curated", "topic_synset_id": "1", "vehicle_synset_id": "2", "v": "curated"},
    {"chain_signature": "both", "topic_synset_id": "3", "vehicle_synset_id": "4", "v": "curated"},
]
HARVEST = [
    {"chain_signature": "harvest", "topic_synset_id": "1", "vehicle_synset_id": "2", "v": "harvest"},
    {"chain_signature": "both", "topic_synset_id": "3", "vehicle_synset_id": "4", "v": "harvest"},
]


def test_cascade_features_take_curated_signature_then_harvest_then_pair():
    find = cascade_lookup(CASCADE, HARVEST)
    assert find("curated", "1", "2")["v"] == "curated"
    assert find("both", "3", "4")["v"] == "curated"
    assert find("harvest", "1", "2")["v"] == "harvest"
    assert find("unseen", "1", "2")["v"] == "harvest"  # harvest wins the pair
    assert find("unseen", "2", "1") is None


def test_pair_rows_carry_label_words_and_the_cascade_features():
    gold = [{"chain_signature": "unseen", "topic": "anxiety", "vehicle": "swarm",
             "topic_synset_id": 1, "vehicle_synset_id": 2, "y_live": 1},
            {"chain_signature": "nothing", "topic": "x", "vehicle": "y",
             "topic_synset_id": 8, "vehicle_synset_id": 9, "y_live": 0}]
    find = cascade_lookup(CASCADE, [{**HARVEST[0], "jaccard_raw": 0.25, "gate_passed": None}])
    rows = pair_rows("gold", gold, find, label="y_live")
    assert len(rows) == 1
    row = rows[0]
    assert (row["set"], row["y"], row["topic"], row["vehicle"]) == ("gold", 1, "anxiety", "swarm")
    assert (row["topic_synset_id"], row["vehicle_synset_id"]) == ("1", "2")
    assert row["jaccard_raw"] == 0.25 and row["gate_passed"] is None
    assert len(row) == 7 + 15


class Syn:
    def __init__(self, name): self._name = name
    def name(self): return self._name
    def pos(self): return "n"
    def lexname(self): return "noun.feeling"
    def min_depth(self): return 3
    def path_similarity(self, other): return 0.125
    def wup_similarity(self, other): return 0.375


def test_each_family_file_has_one_row_per_pair_with_its_join():
    pairs = [{"set": "gold", "chain_signature": "s1", "topic": "anxiety", "vehicle": "swarm",
              "topic_synset_id": "1", "vehicle_synset_id": "2"},
             {"set": "train", "chain_signature": "s2", "topic": "anxiety", "vehicle": "zzz",
              "topic_synset_id": "1", "vehicle_synset_id": "9"}]
    geometry = {"chain_signature": "s1", "n_hops": 4, "max_hop_cos": 0.25, "min_hop_cos": 0.1,
                "mean_hop_cos": 0.18, "std_hop_cos": 0.05, "path_total_cos": 0.72,
                "endpoint_cos_dist": 0.24}
    find = lambda sig, t, v: (geometry, "signature") if sig == "s1" else (None, "none")
    mapped = {"1": Syn("anxiety.n.01"), "2": Syn("swarm.n.01")}
    zipf = {"anxiety": 4.5, "swarm": 3.25, "zzz": 0.0}.get
    out = family_rows(pairs, find, mapped, zipf)
    assert list(out) == ["path_geometry", "taxonomy_distance", "word_frequency"]
    path, taxonomy, frequency = out.values()
    assert [r["chain_signature"] for r in path] == ["s1", "s2"]
    assert path[0]["join"] == "signature" and path[0]["detour_ratio"] == 3.0
    assert path[1] == {"set": "train", "chain_signature": "s2", "join": "none",
                       **dict.fromkeys(PATH_FEATURES)}
    assert taxonomy[0]["wordnet"] == ["anxiety.n.01", "swarm.n.01"]
    assert taxonomy[0]["wup_similarity"] == 0.375
    assert taxonomy[1]["wordnet"] == ["anxiety.n.01", None]
    assert taxonomy[1]["wup_similarity"] is None
    assert frequency[0]["zipf_gap"] == -1.25 and frequency[1]["vehicle_zipf"] == 0.0


def test_covered_says_when_a_pair_has_a_family():
    assert COVERED["path_geometry"]({"join": "pair"})
    assert not COVERED["path_geometry"]({"join": "none"})
    assert COVERED["taxonomy_distance"]({"wordnet": ["a", "b"]})
    assert not COVERED["taxonomy_distance"]({"wordnet": ["a", None]})
    assert COVERED["word_frequency"]({"topic_zipf": 3.0, "vehicle_zipf": 2.0})
    assert not COVERED["word_frequency"]({"topic_zipf": 3.0, "vehicle_zipf": 0.0})


def test_read_jsonl_skips_blank_lines(tmp_path):
    path = tmp_path / "a.jsonl"
    path.write_text(json.dumps({"a": 2}) + "\n\n" + json.dumps({"a": 3}) + "\n")
    assert read_jsonl(path) == [{"a": 2}, {"a": 3}]


def test_training_rows_take_the_vehicle_word_from_the_verdict_of_the_same_chain(tmp_path):
    harvest, verdicts = tmp_path / "harvest.jsonl", tmp_path / "verdicts.jsonl"
    harvest.write_text(json.dumps({"chain_signature": "s1", "y": 1}) + "\n"
                       + json.dumps({"chain_signature": "s2", "y": 0}) + "\n")
    verdicts.write_text(json.dumps({"chain_signature": "s2", "vehicle": "anchor"}) + "\n"
                        + json.dumps({"chain_signature": "s1", "vehicle": "swarm"}) + "\n")
    got = read_training(SimpleNamespace(harvest=harvest, verdicts=verdicts))
    assert [(r["chain_signature"], r["y"], r["vehicle"]) for r in got] == [
        ("s1", 1, "swarm"), ("s2", 0, "anchor")]
