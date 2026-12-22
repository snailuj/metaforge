"""Score the owner's 60 blind marks, once.

    python analysis/judge-score/stage5/score_marks.py MARKS.json

MARKS.json is the page's download (a list of {pair_id, mark, at}) or a dump of
the `marks` collection (a list or dict of documents, bodies bare or under
"data"). Reports the live rate with a Wilson 95% interval and, for each model
in data/stage5_model_scores.jsonl, the AUC against the marks with a 95%
interval from resampling pairs (one pair per topic, so pairs are topics).

Writes data/stage5_result.json and refuses to run if it exists: the marks are
scored once and nothing is tuned on them. It also refuses, writing nothing,
unless every pair has exactly one valid mark.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import logging
import math
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from sklearn.metrics import roc_auc_score

log = logging.getLogger("stage5.score")

DATA = Path(__file__).resolve().parent.parent / "data"
Z95 = 1.959963984540054
DRAWS = 2000
SEED = 0  # Stage 2's bootstrap generator


def wilson(k: int, n: int) -> tuple[float, float]:
    p = k / n
    denom = 1 + Z95 ** 2 / n
    centre = (p + Z95 ** 2 / (2 * n)) / denom
    half = Z95 * math.sqrt(p * (1 - p) / n + Z95 ** 2 / (4 * n * n)) / denom
    return max(0.0, centre - half), min(1.0, centre + half)


def _mark_rows(body):
    """Every object in the file that carries a pair_id and a mark."""
    if isinstance(body, dict):
        if "pair_id" in body and "mark" in body:
            yield body
            return
        for v in body.values():
            yield from _mark_rows(v)
    elif isinstance(body, list):
        for v in body:
            yield from _mark_rows(v)


def collect_marks(body) -> dict:
    """pair_id -> mark, the latest `at` winning where a pair appears twice."""
    latest = {}
    for r in _mark_rows(body):
        have = latest.get(r["pair_id"])
        if have is None or str(r.get("at", "")) > str(have.get("at", "")):
            latest[r["pair_id"]] = r
    return {k: v["mark"] for k, v in latest.items()}


def check_marks(marks: dict, pair_ids: list[str]) -> list[str]:
    problems = [f"unknown pair {k}" for k in sorted(set(marks) - set(pair_ids))]
    problems += [f"pair {k} has mark {v!r}" for k, v in sorted(marks.items()) if v not in ("live", "dead")]
    missing = [k for k in pair_ids if k not in marks]
    if missing:
        problems.append(f"{len(missing)} of {len(pair_ids)} pairs have no mark, first {missing[0]}")
    return problems


def auc_interval(y: np.ndarray, s: np.ndarray) -> dict:
    if len(set(y)) < 2:
        return {"auc": None, "lo": None, "hi": None, "draws_used": 0, "draws_skipped": DRAWS}
    rng = np.random.default_rng(SEED)
    values = []
    for _ in range(DRAWS):
        idx = rng.integers(0, len(y), len(y))
        if len(set(y[idx])) == 2:
            values.append(roc_auc_score(y[idx], s[idx]))
    lo, hi = np.percentile(values, [2.5, 97.5])
    return {"auc": float(roc_auc_score(y, s)), "lo": float(lo), "hi": float(hi),
            "draws_used": len(values), "draws_skipped": DRAWS - len(values)}


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _read_jsonl(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def score(marks: dict, pair_ids: list[str], score_rows: list[dict]) -> dict:
    y = np.array([1 if marks[p] == "live" else 0 for p in pair_ids])
    lo, hi = wilson(int(y.sum()), len(y))
    models = {}
    for name in sorted({r["model"] for r in score_rows}):
        by_pair = {r["pair_id"]: float(r["score"]) for r in score_rows if r["model"] == name}
        if set(by_pair) != set(pair_ids):
            raise ValueError(f"model {name} does not score exactly the marked pairs")
        models[name] = auc_interval(y, np.array([by_pair[p] for p in pair_ids]))
    return {"n_marks": len(y), "n_live": int(y.sum()), "live_rate": float(y.mean()),
            "live_rate_lo": lo, "live_rate_hi": hi, "models": models}


def _report(res: dict) -> str:
    lines = [f"live rate {res['live_rate']:.3f} ({res['n_live']} of {res['n_marks']}), "
             f"Wilson 95% [{res['live_rate_lo']:.3f}, {res['live_rate_hi']:.3f}]"]
    for name, m in res["models"].items():
        lines.append(f"{name}: AUC n/a (one class)" if m["auc"] is None else
                     f"{name}: AUC {m['auc']:.3f}, 95% [{m['lo']:.3f}, {m['hi']:.3f}] "
                     f"({m['draws_skipped']} one-class draws skipped)")
    return "\n".join(lines)


def main(argv=None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(name)s %(message)s")
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("marks")
    ap.add_argument("--pairs", default=str(DATA / "stage5_pairs.jsonl"))
    ap.add_argument("--scores", default=str(DATA / "stage5_model_scores.jsonl"))
    ap.add_argument("--out", default=str(DATA / "stage5_result.json"))
    args = ap.parse_args(argv)
    out = Path(args.out)
    if out.exists():
        sys.exit(f"refusing: {out} exists, so these marks were already scored once")

    pair_ids = [r["pair_id"] for r in _read_jsonl(Path(args.pairs))]
    marks = collect_marks(json.loads(Path(args.marks).read_text()))
    problems = check_marks(marks, pair_ids)
    if problems:
        sys.exit("refusing, nothing written: " + "; ".join(problems))
    log.info("scoring %d marks against %s", len(marks), args.scores)

    res = score(marks, pair_ids, _read_jsonl(Path(args.scores)))
    res["inputs"] = {k: {"path": p, "sha256": _sha256(Path(p))}
                     for k, p in (("marks", args.marks), ("pairs", args.pairs), ("scores", args.scores))}
    res["scored_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    with open(out, "x") as fh:  # exclusive create: a racing second run fails here
        fh.write(json.dumps(res, indent=2, sort_keys=True) + "\n")
    print(_report(res))
    return 0


if __name__ == "__main__":
    sys.exit(main())
