from features import PATH_FEATURES, geometry_lookup, path_features

GEOMETRY = [
    {"chain_signature": "a", "n_hops": 4, "max_hop_cos": 0.25, "min_hop_cos": 0.10,
     "mean_hop_cos": 0.18, "std_hop_cos": 0.05, "path_total_cos": 0.72,
     "endpoint_cos_dist": 0.24},
    {"chain_signature": "b", "n_hops": 5, "max_hop_cos": 0.31, "min_hop_cos": 0.12,
     "mean_hop_cos": 0.20, "std_hop_cos": 0.06, "path_total_cos": 0.90,
     "endpoint_cos_dist": None},
    {"chain_signature": "c", "n_hops": 3, "max_hop_cos": 0.40, "min_hop_cos": 0.20,
     "mean_hop_cos": 0.30, "std_hop_cos": 0.08, "path_total_cos": 0.60,
     "endpoint_cos_dist": 0.15},
]
CHAINS = [
    {"chain_signature": "a", "topic_synset_id": "11", "vehicle_synset_id": "22"},
    {"chain_signature": "b", "topic_synset_id": "11", "vehicle_synset_id": "33"},
    {"chain_signature": "c", "topic_synset_id": "11", "vehicle_synset_id": "22"},
    {"chain_signature": "no-geometry", "topic_synset_id": "44", "vehicle_synset_id": "55"},
]


def test_path_features_are_the_hop_figures_and_the_detour():
    got = path_features(GEOMETRY[0])
    assert list(got) == PATH_FEATURES
    assert got == {"max_hop_cos": 0.25, "mean_hop_cos": 0.18, "min_hop_cos": 0.10,
                   "std_hop_cos": 0.05, "n_hops": 4, "detour_ratio": 3.0}


def test_detour_is_missing_without_an_endpoint_distance():
    assert path_features(GEOMETRY[1])["detour_ratio"] is None
    assert path_features(GEOMETRY[1])["max_hop_cos"] == 0.31


def test_no_geometry_row_gives_every_feature_missing():
    assert path_features(None) == dict.fromkeys(PATH_FEATURES)


def test_lookup_takes_the_signature_before_the_pair():
    find = geometry_lookup(GEOMETRY, CHAINS)
    assert find("c", "11", "22") == (GEOMETRY[2], "signature")


def test_lookup_falls_back_to_the_first_geometry_chain_of_the_pair():
    find = geometry_lookup(GEOMETRY, CHAINS)
    assert find("unseen", "11", "22") == (GEOMETRY[0], "pair")
    assert find("unseen", "11", "33") == (GEOMETRY[1], "pair")


def test_lookup_reports_none_for_an_unknown_pair():
    find = geometry_lookup(GEOMETRY, CHAINS)
    assert find("unseen", "44", "55") == (None, "none")
    assert find("unseen", "22", "11") == (None, "none")


def test_lookup_never_joins_on_an_empty_synset_id():
    chains = CHAINS + [{"chain_signature": "a", "topic_synset_id": "66", "vehicle_synset_id": ""}]
    find = geometry_lookup(GEOMETRY, chains)
    assert find("unseen", "66", "") == (None, "none")
