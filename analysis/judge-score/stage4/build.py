"""Build the Stage 4 pair table and one feature file per family (data/stage4_*.jsonl).

Needs the pinned checkouts, WordNet 3.0 (NLTK_DATA) and wordfreq. score.py
rebuilds every figure from the files written here.
"""
from __future__ import annotations

import argparse
import collections
import gzip
import json
import logging
import sys
import time
from pathlib import Path

from features import (frequency_features, geometry_lookup, map_synsets, parse_lexicon,
                      path_features, taxonomy_features)

log = logging.getLogger("stage4_build")

HERE = Path(__file__).resolve().parent
DATA = HERE.parent / "data"
CASCADE_FEATURES = ["shared_props_count", "topic_props_count", "vehicle_props_count",
                    "jaccard_raw", "salience_sum_shared", "topic_concreteness",
                    "vehicle_concreteness", "signed_delta", "ortony_score", "gate_passed",
                    "cosine_distance", "re_rank_bonus", "type_diversity_bonus",
                    "contrast_count", "cascade_score_prod"]
CHAIN_FILES = ("curated", "spike_r1", "spike_r2")  # the files the geometry was built from
COVERED = {
    "path_geometry": lambda r: r["join"] != "none",
    "taxonomy_distance": lambda r: None not in r["wordnet"],
    "word_frequency": lambda r: r["topic_zipf"] > 0 and r["vehicle_zipf"] > 0,
}


def read_jsonl(path) -> list[dict]:
    with open(path, encoding="utf-8") as fh:
        rows = [json.loads(line) for line in fh if line.strip()]
    log.info("read %d rows from %s", len(rows), path)
    return rows


def write_jsonl(path, rows) -> None:
    Path(path).write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")
    log.info("wrote %d rows to %s", len(rows), path)


def cascade_lookup(cascade_rows: list[dict], harvest_rows: list[dict]):
    """The feature lookup of the 19 Dec script: signature first, then the synset pair."""
    pair = lambda r: (str(r.get("topic_synset_id")), str(r.get("vehicle_synset_id")))
    curated = {r["chain_signature"]: r for r in cascade_rows}
    harvest = {r["chain_signature"]: r for r in harvest_rows}
    by_pair = {pair(r): r for r in cascade_rows}
    by_pair.update({pair(r): r for r in harvest_rows})

    def find(signature, topic_id, vehicle_id):
        return (curated.get(signature) or harvest.get(signature)
                or by_pair.get((str(topic_id), str(vehicle_id))))

    return find


def pair_rows(which: str, graded: list[dict], find, *, label: str) -> list[dict]:
    """One row per graded pair that has cascade features."""
    out = []
    for g in graded:
        features = find(g["chain_signature"], g["topic_synset_id"], g["vehicle_synset_id"])
        if features is None:
            continue
        out.append({"set": which, "chain_signature": g["chain_signature"], "topic": g["topic"],
                    "vehicle": g["vehicle"], "topic_synset_id": str(g["topic_synset_id"]),
                    "vehicle_synset_id": str(g["vehicle_synset_id"]), "y": g[label],
                    **{name: features.get(name) for name in CASCADE_FEATURES}})
    return out


def family_rows(pairs: list[dict], find_geometry, mapped: dict, zipf) -> dict:
    """{family: one feature row per pair, in pair order}."""
    out = {"path_geometry": [], "taxonomy_distance": [], "word_frequency": []}
    for p in pairs:
        key = {"set": p["set"], "chain_signature": p["chain_signature"]}
        geometry, join = find_geometry(p["chain_signature"], p["topic_synset_id"],
                                       p["vehicle_synset_id"])
        out["path_geometry"].append({**key, "join": join, **path_features(geometry)})
        topic, vehicle = (mapped.get(p[side]) for side in ("topic_synset_id", "vehicle_synset_id"))
        out["taxonomy_distance"].append({
            **key, "wordnet": [s.name() if s else None for s in (topic, vehicle)],
            **taxonomy_features(topic, vehicle)})
        out["word_frequency"].append(
            {**key, **frequency_features(p["topic"], p["vehicle"], zipf)})
    return out


def _gold(args) -> list[dict]:
    sys.path.insert(0, str(Path(args.scripts)))
    from judge_corpus import drop_bad_sense_tagged, liveness_rows, load_resolved

    return liveness_rows(drop_bad_sense_tagged(load_resolved(args.gold)))


def read_training(args) -> list[dict]:
    """Judge-labelled pairs; the vehicle word comes from the verdict file."""
    words = {r["chain_signature"]: r["vehicle"] for r in read_jsonl(args.verdicts)}
    return [{**r, "vehicle": words[r["chain_signature"]]} for r in read_jsonl(args.harvest)]


def _wordnet(args, pairs):
    from nltk.corpus import wordnet as wn

    if wn.get_version() != "3.0":
        raise RuntimeError(f"expected WordNet 3.0, found {wn.get_version()}")
    wanted = {p[k] for p in pairs for k in ("topic_synset_id", "vehicle_synset_id")}
    with gzip.open(args.lexicon, "rt", encoding="utf-8") as fh:
        entries = parse_lexicon(fh, wanted)
    mapped, how = map_synsets(entries, wn.all_synsets(),
                              lambda lemma: wn.synsets(lemma.replace(" ", "_")))
    counts = collections.Counter(how.values())
    counts["not_in_lexicon"] = len(wanted - set(entries))
    records = [{"synset_id": i, "how": how.get(i, "not_in_lexicon"),
                "wordnet": mapped[i].name() if i in mapped else None,
                "lexicon_definition": entries.get(i, (None, None))[1]} for i in sorted(wanted)]
    return mapped, counts, records


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    for name in ("scripts", "gold", "harvest", "verdicts", "cascade", "gold-features",
                 "geometry", "chains-dir", "lexicon"):
        parser.add_argument(f"--{name}", required=True)
    parser.add_argument("--out", default=DATA)
    args = parser.parse_args(argv)
    from wordfreq import zipf_frequency

    started = time.monotonic()
    harvest = read_jsonl(args.harvest)
    find = cascade_lookup(read_jsonl(args.cascade) + read_jsonl(args.gold_features), harvest)
    train = read_training(args)
    pairs = (pair_rows("train", train, cascade_lookup([], harvest), label="y")
             + pair_rows("gold", _gold(args), find, label="y_live"))
    chains = [c for name in CHAIN_FILES
              for c in read_jsonl(Path(args.chains_dir) / f"chain-topics_{name}.jsonl")]
    mapped, counts, synsets = _wordnet(args, pairs)
    families = family_rows(pairs, geometry_lookup(read_jsonl(args.geometry), chains), mapped,
                           lambda word: zipf_frequency(word, "en"))
    out = Path(args.out)
    write_jsonl(out / "stage4_rows.jsonl", pairs)
    write_jsonl(out / "stage4_synset_map.jsonl", synsets)
    for name, rows in families.items():
        write_jsonl(out / f"stage4_features_{name}.jsonl", rows)
    sets = collections.Counter(p["set"] for p in pairs)
    print(f"STAGE4 pairs train={sets['train']} gold={sets['gold']}")
    print("STAGE4 synsets " + " ".join(f"{k}={v}" for k, v in sorted(counts.items())))
    log.info("build took %.1fs", time.monotonic() - started)
    return 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
    raise SystemExit(main())
