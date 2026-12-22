from features import (FREQUENCY_FEATURES, TAXONOMY_FEATURES, frequency_features,
                      map_synsets, parse_lexicon, taxonomy_features)


class Syn:
    def __init__(self, name, pos="n", lexname="noun.feeling", definition="", depth=4,
                 lemmas=(), path=None, wup=None):
        self._name, self._pos, self._lex, self._def = name, pos, lexname, definition
        self._depth, self.lemmas, self.path, self.wup = depth, lemmas, path or {}, wup or {}

    def name(self): return self._name
    def pos(self): return self._pos
    def lexname(self): return self._lex
    def definition(self): return self._def
    def min_depth(self): return self._depth
    def path_similarity(self, other): return self.path.get(other.name(), 0.111)
    def wup_similarity(self, other): return self.wup.get(other.name(), 0.222)


def test_taxonomy_reads_each_relation_from_the_topic_side():
    topic = Syn("anxiety", depth=6, path={"swarm": 0.125}, wup={"swarm": 0.375})
    vehicle = Syn("swarm", lexname="noun.group", depth=4, path={"anxiety": 0.9},
                  wup={"anxiety": 0.9})
    got = taxonomy_features(topic, vehicle)
    assert list(got) == TAXONOMY_FEATURES
    assert got == {"same_lexfile": 0, "path_similarity": 0.125, "wup_similarity": 0.375,
                   "topic_depth": 6, "vehicle_depth": 4, "depth_gap": -2}


def test_same_lexicographer_file_is_one():
    assert taxonomy_features(Syn("a"), Syn("b"))["same_lexfile"] == 1


def test_no_similarity_across_parts_of_speech_but_both_depths_stay():
    got = taxonomy_features(Syn("a", depth=3), Syn("b", pos="v", lexname="verb.motion", depth=2))
    assert got["path_similarity"] is None and got["wup_similarity"] is None
    assert (got["topic_depth"], got["vehicle_depth"], got["depth_gap"]) == (3, 2, -1)


def test_adjectives_have_no_depth_or_similarity():
    got = taxonomy_features(Syn("a", pos="s", lexname="adj.all", depth=0),
                            Syn("b", pos="s", lexname="adj.all", depth=0))
    assert got == {"same_lexfile": 1, "path_similarity": None, "wup_similarity": None,
                   "topic_depth": None, "vehicle_depth": None, "depth_gap": None}


def test_an_unmapped_side_leaves_every_taxonomy_feature_missing():
    assert taxonomy_features(None, Syn("b")) == dict.fromkeys(TAXONOMY_FEATURES)
    assert taxonomy_features(Syn("a"), None) == dict.fromkeys(TAXONOMY_FEATURES)


def test_lexicon_dump_gives_pos_definition_and_lemmas_of_wanted_ids():
    lines = [
        "CREATE TABLE synsets (\n",
        "INSERT INTO synsets VALUES('7','n','the dog''s (usual) bed');\n",
        "INSERT INTO synsets VALUES('8','n','not wanted');\n",
        "INSERT INTO lemmas VALUES('dog''s bed','7');\n",
        "INSERT INTO lemmas VALUES('basket','7');\n",
        "INSERT INTO lemmas VALUES('other','8');\n",
    ]
    assert parse_lexicon(lines, {"7", "9"}) == {
        "7": ("n", "the dog's (usual) bed", ["basket", "dog's bed"])}


def _map(entry, synsets):
    by_lemma = lambda lemma: [s for s in synsets if lemma.replace(" ", "_") in s.lemmas]
    mapped, how = map_synsets({"1": entry}, synsets, by_lemma)
    return (mapped["1"].name() if "1" in mapped else None), how["1"]


def test_maps_on_an_identical_definition_ignoring_punctuation():
    synsets = [Syn("x.n.01", definition="A state; of nervous excitement"),
               Syn("y.n.01", definition="something else entirely")]
    assert _map(("n", "a state of nervous excitement", []), synsets) == ("x.n.01", "definition")


def test_shared_definition_is_settled_by_the_shared_lemma():
    synsets = [Syn("brace.n.04", definition="a punctuation mark", lemmas=("brace",)),
               Syn("parenthesis.n.01", definition="a punctuation mark", lemmas=("parenthesis",))]
    got = _map(("n", "a punctuation mark", ["parenthesis"]), synsets)
    assert got == ("parenthesis.n.01", "definition")


def test_reworded_definition_maps_to_the_closest_synset_sharing_a_lemma():
    synsets = [Syn("scion.n.01", definition="a descendent or heir", lemmas=("scion",)),
               Syn("scion.n.02", definition="a woody shoot for grafting", lemmas=("scion",))]
    assert _map(("n", "a descendant or heir", ["scion"]), synsets) == ("scion.n.01", "lemma")


def test_a_distant_definition_stays_unmapped():
    synsets = [Syn("sarcasm.n.01", definition="witty language used to convey scorn",
                   lemmas=("satire",))]
    entry = ("n", "a genre of literature in which shortcomings are ridiculed", ["satire"])
    assert _map(entry, synsets) == (None, "unmapped")


def test_the_other_part_of_speech_never_matches():
    synsets = [Syn("warrant.v.01", pos="v", definition="a formal permit", lemmas=("warrant",))]
    assert _map(("n", "a formal permit", ["warrant"]), synsets) == (None, "unmapped")


def test_satellite_adjectives_count_as_adjectives():
    synsets = [Syn("loud.s.01", pos="s", definition="gradually increasing in volume")]
    got = _map(("a", "gradually increasing in volume", []), synsets)
    assert got == ("loud.s.01", "definition")


def test_frequency_gap_is_vehicle_minus_topic():
    zipf = {"anxiety": 4.5, "swarm": 3.25}.get
    got = frequency_features("anxiety", "swarm", zipf)
    assert list(got) == FREQUENCY_FEATURES
    assert got == {"topic_zipf": 4.5, "vehicle_zipf": 3.25, "zipf_gap": -1.25}


def test_frequency_reads_underscored_lemmas_as_phrases():
    zipf = {"hot air": 3.75, "dog": 5.0}.get
    assert frequency_features("hot_air", "dog", zipf)["topic_zipf"] == 3.75
