"""Stage 4 feature builders (SPEC4.md). Pure functions; build.py feeds them files."""
from __future__ import annotations

import difflib
import re

PATH_FEATURES = ["max_hop_cos", "mean_hop_cos", "min_hop_cos", "std_hop_cos",
                 "n_hops", "detour_ratio"]
TAXONOMY_FEATURES = ["same_lexfile", "path_similarity", "wup_similarity",
                     "topic_depth", "vehicle_depth", "depth_gap"]
FREQUENCY_FEATURES = ["topic_zipf", "vehicle_zipf", "zipf_gap"]
# below this, two definitions that share a lemma are taken to be different senses
MIN_DEFINITION_RATIO = 0.5
HIERARCHY_POS = ("n", "v")  # WordNet has no is-a tree for adjectives or adverbs

_SYNSET = re.compile(r"INSERT INTO synsets VALUES\('(\d+)','(\w)','(.*)'\);$")
_LEMMA = re.compile(r"INSERT INTO lemmas VALUES\('(.*)','(\d+)'\);$")


def path_features(geometry: dict | None) -> dict:
    """Features of one chain's path; every one missing when the chain has no geometry."""
    if geometry is None:
        return dict.fromkeys(PATH_FEATURES)
    total, endpoint = geometry["path_total_cos"], geometry["endpoint_cos_dist"]
    # same rule as detour_ratio in metaphor_graph_features.py
    detour = total / endpoint if total and endpoint else None
    return {**{name: geometry[name] for name in PATH_FEATURES[:-1]}, "detour_ratio": detour}


def geometry_lookup(geometry_rows: list[dict], chain_rows: list[dict]):
    """find(signature, topic_id, vehicle_id) -> (row or None, how it joined).

    The geometry file has no synset ids, so the pair fallback reads them from the
    chain files and takes the first chain of the pair in geometry file order.
    """
    by_signature = {row["chain_signature"]: row for row in geometry_rows}
    pair_of = {c["chain_signature"]: (str(c.get("topic_synset_id") or ""),
                                      str(c.get("vehicle_synset_id") or ""))
               for c in chain_rows}
    by_pair: dict[tuple[str, str], dict] = {}
    for row in geometry_rows:
        pair = pair_of.get(row["chain_signature"])
        if pair and all(pair):
            by_pair.setdefault(pair, row)

    def find(signature: str, topic_id: str, vehicle_id: str):
        if signature in by_signature:
            return by_signature[signature], "signature"
        row = by_pair.get((str(topic_id), str(vehicle_id)))
        return (row, "pair") if row else (None, "none")

    return find


def taxonomy_features(topic, vehicle) -> dict:
    """WordNet relations of two synsets; all missing if either side is unmapped."""
    if topic is None or vehicle is None:
        return dict.fromkeys(TAXONOMY_FEATURES)
    depth = lambda s: s.min_depth() if s.pos() in HIERARCHY_POS else None
    comparable = topic.pos() == vehicle.pos() and topic.pos() in HIERARCHY_POS
    topic_depth, vehicle_depth = depth(topic), depth(vehicle)
    return {
        "same_lexfile": int(topic.lexname() == vehicle.lexname()),
        "path_similarity": topic.path_similarity(vehicle) if comparable else None,
        "wup_similarity": topic.wup_similarity(vehicle) if comparable else None,
        "topic_depth": topic_depth,
        "vehicle_depth": vehicle_depth,
        "depth_gap": None if None in (topic_depth, vehicle_depth) else vehicle_depth - topic_depth,
    }


def parse_lexicon(lines, wanted: set[str]) -> dict:
    """{synset id: (pos, definition, sorted lemmas)} from the baseline lexicon SQL dump."""
    unquote = lambda text: text.replace("''", "'")
    synsets, lemmas = {}, {}
    for line in lines:
        line = line.rstrip("\n")
        if (m := _SYNSET.match(line)) and m[1] in wanted:
            synsets[m[1]] = (m[2], unquote(m[3]))
        elif (m := _LEMMA.match(line)) and m[2] in wanted:
            lemmas.setdefault(m[2], []).append(unquote(m[1]))
    return {i: (pos, text, sorted(lemmas.get(i, []))) for i, (pos, text) in synsets.items()}


def _words(text: str) -> str:
    return " ".join(re.sub(r"[^a-z0-9]+", " ", text.lower()).split())


def _pos(tag: str) -> str:
    return "a" if tag == "s" else tag


def map_synsets(entries: dict, wn_synsets, synsets_for) -> tuple[dict, dict]:
    """Map lexicon synsets to WordNet 3.0: ({id: synset}, {id: how it mapped}).

    The lexicon uses SQLunet ids, so the match is on the text: the same definition,
    else the closest definition among synsets that share a lemma.
    """
    by_text: dict[tuple[str, str], list] = {}
    for synset in wn_synsets:
        by_text.setdefault((_pos(synset.pos()), _words(synset.definition())), []).append(synset)
    mapped, how = {}, {}
    for ident, (pos, definition, lemmas) in entries.items():
        pos, text = _pos(pos), _words(definition)
        sharing = {s.name(): s for lemma in lemmas for s in synsets_for(lemma)
                   if _pos(s.pos()) == pos}
        exact = by_text.get((pos, text), [])
        if len(exact) > 1:
            exact = [s for s in exact if s.name() in sharing]
        if len(exact) == 1:
            mapped[ident], how[ident] = exact[0], "definition"
            continue
        ratio = lambda s: difflib.SequenceMatcher(
            None, text, _words(s.definition()), autojunk=False).ratio()
        scored = [(ratio(s), name) for name, s in sorted(sharing.items())]
        best = max(scored, default=(0.0, ""))
        if best[0] >= MIN_DEFINITION_RATIO:
            mapped[ident], how[ident] = sharing[best[1]], "lemma"
        else:
            how[ident] = "unmapped"
    return mapped, how


def frequency_features(topic: str, vehicle: str, zipf) -> dict:
    """Zipf frequency of the two words as graded; 0 means not in the frequency list."""
    t, v = (zipf(word.replace("_", " ")) for word in (topic, vehicle))
    return {"topic_zipf": t, "vehicle_zipf": v, "zipf_gap": v - t}
