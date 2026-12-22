"""Stage 2 figures, as SPEC2.md defines them, from saved files only.

Reads data/june_calls.jsonl and data/auc_scores.jsonl, writes
data/stage2_figures.json and prints a table.
"""
from __future__ import annotations

import argparse
import json
import logging
import time
from pathlib import Path

import numpy as np
from scipy.stats import rankdata

from kappa_replay import REPORTED

log = logging.getLogger("stage2_scoring")

DATA = Path(__file__).resolve().parent / "data"
DRAWS = 2000
RUNS = ("old", "cleaned")
UNITS = ("calls", "pairs")
JULY_CONFUSION = REPORTED["pre-cutover"][2]  # input 4 of the spec
JULY_REPEATS = 5
VERSIONS, MAX_OF_SIX = 6, 1.267
NOT_EVALUABLE = "FAIL (not evaluable)"


def kappa(gold, pred):
    """Cohen's kappa; None when gold or pred holds fewer than two classes."""
    gold, pred = np.asarray(gold), np.asarray(pred)
    if len(set(gold.tolist())) < 2 or len(set(pred.tolist())) < 2:
        return None
    agreed = np.mean(gold == pred)
    chance = sum(np.mean(gold == c) * np.mean(pred == c) for c in (0, 1))
    return float((agreed - chance) / (1 - chance))


def auc(y, score):
    """Mann-Whitney AUC, ties counted as half; None for a single class."""
    y = np.asarray(y)
    live = int((y == 1).sum())
    dead = len(y) - live
    if not live or not dead:
        return None
    ranks = rankdata(np.asarray(score, dtype=float))
    return float((ranks[y == 1].sum() - live * (live + 1) / 2) / (live * dead))


def kappa_stat(rows):
    return kappa([r["gold"] for r in rows], [r["pred"] for r in rows])


def auc_stat(rows):
    return auc([r["y"] for r in rows], [r["score"] for r in rows])


def frozen_minus_nonfrozen(rows):
    frozen = kappa_stat([r for r in rows if r["frozen"]])
    other = kappa_stat([r for r in rows if not r["frozen"]])
    return None if frozen is None or other is None else frozen - other


def majority_pairs(rows):
    """One row per pair: the commonest non-null pred, None on a tie."""
    pairs: dict[str, list[dict]] = {}
    for r in rows:
        pairs.setdefault(r["chain_signature"], []).append(r)
    out = []
    for signature, votes in pairs.items():
        live = sum(r["pred"] == 1 for r in votes)
        dead = sum(r["pred"] == 0 for r in votes)
        first = votes[0]
        out.append({"chain_signature": signature, "topic": first["topic"],
                    "gold": first["gold"], "frozen": first["frozen"],
                    "pred": None if live == dead else int(live > dead)})
    return out


def _percentiles(values):
    if not values:
        return None, None
    lo, hi = np.percentile(values, [2.5, 97.5])
    return float(lo), float(hi)


def topic_interval(rows, stat, *, draws=DRAWS):
    """Point on all rows plus the 95% interval from resampling whole topics."""
    by_topic: dict[str, list[dict]] = {}
    for r in rows:
        by_topic.setdefault(str(r["topic"]), []).append(r)
    topics = sorted(by_topic)
    point = stat(rows)
    rng = np.random.default_rng(0)  # one per figure, so order does not matter
    values = []
    for _ in range(draws if topics else 0):
        drawn = rng.integers(0, len(topics), len(topics))
        value = stat([r for i in drawn for r in by_topic[topics[i]]])
        if value is not None:
            values.append(value)
    lo, hi = _percentiles(values)
    return {"point": point, "lo": lo, "hi": hi, "skipped": draws - len(values),
            "n_rows": len(rows),
            "n_pairs": len({r["chain_signature"] for r in rows}),
            "n_topics": len(topics)}


def _june_figure(rows, stat):
    """Abstentions are dropped before anything is counted or drawn."""
    scored = [r for r in rows if r["pred"] is not None]
    return {**topic_interval(scored, stat), "abstained": len(rows) - len(scored)}


def june_figures(rows):
    subsets = (
        ("June-Kappa-All", lambda r: True, kappa_stat),
        ("June-Kappa-Frozen", lambda r: r["frozen"], kappa_stat),
        ("June-Kappa-Nonfrozen", lambda r: not r["frozen"], kappa_stat),
        ("June-Frozen-Minus-Nonfrozen", lambda r: True, frozen_minus_nonfrozen),
    )
    runs = {run: [r for r in rows if r["run"] == run] for run in RUNS}
    units = {run: {"calls": calls, "pairs": majority_pairs(calls)}
             for run, calls in runs.items()}
    out = {}
    for name, keep, stat in subsets:
        started = time.monotonic()
        out[name] = {run: {unit: _june_figure(list(filter(keep, units[run][unit])), stat)
                           for unit in UNITS} for run in RUNS}
        log.info("%s: %.1fs", name, time.monotonic() - started)
    return out


def auc_figures(rows):
    return {
        "AUC-All": topic_interval(rows, auc_stat),
        "AUC-Frozen": topic_interval([r for r in rows if r["frozen"]], auc_stat),
        "AUC-Nonfrozen": topic_interval([r for r in rows if not r["frozen"]], auc_stat),
    }


def _kappa_of_table(cells):
    """Kappa of a flat (gold, pred) count table in order 00, 01, 10, 11."""
    return kappa(np.repeat([0, 0, 1, 1], cells), np.repeat([0, 1, 0, 1], cells))


def july_width(confusion, *, repeats=JULY_REPEATS, draws=DRAWS):
    """Interval from the July confusion matrix alone, treating pairs as independent."""
    table = []
    for row in confusion:
        margin = round(sum(row) / repeats)
        dead = round(row[0] / repeats)
        table.append([dead, margin - dead])
    cells = np.array(table).ravel()
    pairs = int(cells.sum())
    samples = np.random.default_rng(0).multinomial(pairs, cells / pairs, size=draws)
    values = [v for v in map(_kappa_of_table, samples) if v is not None]
    lo, hi = _percentiles(values)
    return {"point_reported": REPORTED["pre-cutover"][0], "pairs_table": table,
            "point_of_table": _kappa_of_table(cells), "lo": lo, "hi": hi,
            "sd": float(np.std(values)), "skipped": draws - len(values),
            "n_rows": pairs, "n_pairs": pairs, "n_topics": None}


def tuning_optimism(sd):
    return {"sd": sd, "versions": VERSIONS, "factor": MAX_OF_SIX,
            "excess": sd * MAX_OF_SIX}


def _verdict(checks):
    """checks: (value or None, test). Every check must hold."""
    if any(value is None for value, _ in checks):
        return NOT_EVALUABLE
    return "PASS" if all(test(value) for value, test in checks) else "FAIL"


def pass_marks(figures):
    """The June marks name no run or unit, so all four must hold."""
    june = lambda name: [figures[name][run][unit] for run in RUNS for unit in UNITS]
    gate = [(f["lo"], lambda lo: lo >= 0.30) for f in june("June-Kappa-Frozen")]
    paired = june("June-Frozen-Minus-Nonfrozen")
    not_inflated = ([(f["lo"], lambda lo: lo <= 0) for f in paired]
                    + [(f["hi"], lambda hi: hi >= 0) for f in paired])
    chance = [(figures[name]["lo"], lambda lo: lo > 0.50)
              for name in ("AUC-All", "AUC-Frozen")]
    return {"Judge-Clears-June-Gate": _verdict(gate),
            "Judge-Not-Inflated-By-Tuning": _verdict(not_inflated),
            "Features-Beat-Chance": _verdict(chance)}


def _number(value):
    return "n/a" if value is None else f"{value:.4f}"


def _line(label, f):
    extra = f" abstained={f['abstained']}" if "abstained" in f else ""
    return (f"STAGE2 {label} point={_number(f['point'])} "
            f"interval=[{_number(f['lo'])}, {_number(f['hi'])}] rows={f['n_rows']} "
            f"pairs={f['n_pairs']} topics={f['n_topics']} "
            f"skipped={f['skipped']}{extra}")


def table_lines(figures, marks):
    lines = []
    for name, figure in figures.items():
        if name.startswith("June"):
            lines += [_line(f"{name} {run} {unit}", figure[run][unit])
                      for run in RUNS for unit in UNITS]
        elif name.startswith("AUC"):
            lines.append(_line(name, figure))
    july = figures["July-Kappa-Width"]
    lines.append(f"STAGE2 July-Kappa-Width reported={july['point_reported']} "
                 f"table={july['pairs_table']} point_of_table="
                 f"{_number(july['point_of_table'])} interval=[{_number(july['lo'])}, "
                 f"{_number(july['hi'])}] sd={_number(july['sd'])} "
                 f"rows={july['n_rows']} skipped={july['skipped']}")
    tuning = figures["Tuning-Optimism"]
    lines.append(f"STAGE2 Tuning-Optimism excess={_number(tuning['excess'])} "
                 f"(sd {_number(tuning['sd'])} x {tuning['factor']})")
    return lines + [f"PASSMARK {name}: {verdict}" for name, verdict in marks.items()]


def _read(path):
    with open(path, encoding="utf-8") as fh:
        rows = [json.loads(line) for line in fh if line.strip()]
    log.info("read %d rows from %s", len(rows), path)
    return rows


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--june", default=DATA / "june_calls.jsonl")
    parser.add_argument("--auc", default=DATA / "auc_scores.jsonl")
    parser.add_argument("--out", default=DATA / "stage2_figures.json")
    args = parser.parse_args(argv)
    july = july_width(JULY_CONFUSION)
    figures = {**june_figures(_read(args.june)), **auc_figures(_read(args.auc)),
               "July-Kappa-Width": july, "Tuning-Optimism": tuning_optimism(july["sd"])}
    Path(args.out).write_text(json.dumps(figures, indent=2) + "\n")
    print("\n".join(table_lines(figures, pass_marks(figures))))
    return 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.WARNING, format="%(levelname)s: %(message)s")
    raise SystemExit(main())
