"""Stage 4 figures (SPEC4.md) from the saved data/stage4_*.jsonl files only."""
from __future__ import annotations

import argparse
import collections
import json
import logging
import time
from pathlib import Path

from build import CASCADE_FEATURES, COVERED, DATA, read_jsonl, write_jsonl
from features import FREQUENCY_FEATURES, PATH_FEATURES, TAXONOMY_FEATURES
from model import fit_scores, paired_bootstrap, training_rows, verdict

log = logging.getLogger("stage4_score")

FAMILIES = {"Path-Geometry": ("path_geometry", PATH_FEATURES),
            "Taxonomy-Distance": ("taxonomy_distance", TAXONOMY_FEATURES),
            "Word-Frequency": ("word_frequency", FREQUENCY_FEATURES)}
MODELS = {"Baseline": CASCADE_FEATURES,
          **{name: CASCADE_FEATURES + columns for name, (_, columns) in FAMILIES.items()},
          "All-Families": CASCADE_FEATURES + [c for _, cols in FAMILIES.values() for c in cols]}
FIXED = "Baseline-Fixed-C1"


def merge(pairs: list[dict], families: list[list[dict]]) -> list[dict]:
    """Each pair row with the columns of its row in every family file."""
    indexes = [{(r["set"], r["chain_signature"]): r for r in rows} for rows in families]
    out = []
    for pair in pairs:
        row = dict(pair)
        for index in indexes:
            row.update(index[(pair["set"], pair["chain_signature"])])
        out.append(row)
    return out


def coverage(family: str, rows: list[dict], kept: set) -> dict:
    out = {}
    for which in ("train", "gold"):
        used = [r for r in rows if r["set"] == which and (which, r["chain_signature"]) in kept]
        out[which] = {"covered": sum(map(COVERED[family], used)), "of": len(used)}
        if family == "path_geometry":
            out[which]["join"] = dict(sorted(collections.Counter(r["join"] for r in used).items()))
    return out


def check_against_saved(rows: list[dict], scores, saved: list[dict]) -> float:
    """Largest gap to the saved 19 Dec scores; refuse a different pair set or score."""
    by_signature = {r["chain_signature"]: r["score"] for r in saved}
    if {r["chain_signature"] for r in rows} != set(by_signature):
        raise ValueError("gold pairs differ from the saved 19 Dec pairs")
    gap = max(abs(float(s) - by_signature[r["chain_signature"]]) for r, s in zip(rows, scores))
    if gap > 1e-9:
        raise ValueError(f"baseline at C=1 differs from the saved 19 Dec scores by {gap}")
    return gap


def _lines(figures: dict) -> list[str]:
    span = lambda pair: f"[{pair[0]:+.4f}, {pair[1]:+.4f}]"
    lines = [f"STAGE4 rows train={figures['n_train']} gold={figures['n_gold']} "
             f"topics={figures['n_topics']}"]
    lines += [f"STAGE4 coverage {name} " + " ".join(
        f"{which}={c['covered']}/{c['of']}" + (f" join={c['join']}" if "join" in c else "")
        for which, c in cover.items()) for name, cover in figures["coverage"].items()]
    for name, f in figures["models"].items():
        lines.append(f"STAGE4 {name} C={f['c']} auc={f['auc']:.4f} "
                     f"auc95=[{f['auc95'][0]:.4f}, {f['auc95'][1]:.4f}] diff={f['diff']:+.4f} "
                     f"diff95={span(f['diff95'])} diff9833={span(f['diff9833'])} "
                     f"skipped={f['skipped']}")
    return lines + [f"PASSMARK Family-Beats-Baseline {name}: {f['verdict']}"
                    for name, f in figures["models"].items() if "verdict" in f]


def _load(data: Path):
    """(train, gold, family files) with gold topics removed from train."""
    pairs = read_jsonl(data / "stage4_rows.jsonl")
    files = {name: read_jsonl(data / f"stage4_features_{stem}.jsonl")
             for name, (stem, _) in FAMILIES.items()}
    rows = merge(pairs, list(files.values()))
    gold = [r for r in rows if r["set"] == "gold"]
    train = training_rows([r for r in rows if r["set"] == "train"], gold)
    return train, gold, files


def _fit_all(train: list[dict], gold: list[dict]) -> dict:
    fits = {}
    for name, columns, c in [(FIXED, CASCADE_FEATURES, 1.0),
                             *((name, columns, None) for name, columns in MODELS.items())]:
        started = time.monotonic()
        fits[name] = fit_scores(train, gold, columns, c=c)
        log.info("%s: C=%s inner=%s %.1fs", name, fits[name]["c"], fits[name]["inner_auc"],
                 time.monotonic() - started)
    return fits


def _figures(train: list[dict], gold: list[dict], files: dict, fits: dict) -> dict:
    kept = {(r["set"], r["chain_signature"]) for r in train + gold}
    models = paired_bootstrap(gold, {name: f["scores"] for name, f in fits.items()}, "Baseline")
    for name, figure in models.items():
        figure["c"], figure["inner_auc"] = fits[name]["c"], fits[name]["inner_auc"]
        if name in FAMILIES:
            figure["verdict"] = verdict(figure)
    return {"n_train": len(train), "n_gold": len(gold),
            "n_topics": len({r["topic_synset_id"] for r in gold}),
            "coverage": {name: coverage(stem, files[name], kept)
                         for name, (stem, _) in FAMILIES.items()},
            "models": models}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--data", default=DATA)
    parser.add_argument("--saved", help="19 Dec per-pair scores the C=1 baseline must equal")
    args = parser.parse_args(argv)
    data = Path(args.data)
    train, gold, files = _load(data)
    fits = _fit_all(train, gold)
    if args.saved:
        gap = check_against_saved(gold, fits[FIXED]["scores"], read_jsonl(args.saved))
        print(f"CHECK stage4 baseline at C=1 against saved 19 Dec scores: max gap={gap:.1e} OK")
    figures = _figures(train, gold, files, fits)
    write_jsonl(data / "stage4_scores.jsonl",
                [{"chain_signature": r["chain_signature"], "topic": r["topic"],
                  "topic_synset_id": r["topic_synset_id"], "y": r["y"],
                  "scores": {name: float(f["scores"][i]) for name, f in fits.items()}}
                 for i, r in enumerate(gold)])
    (data / "stage4_figures.json").write_text(json.dumps(figures, indent=2) + "\n")
    print("\n".join(_lines(figures)))
    return 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
    raise SystemExit(main())
