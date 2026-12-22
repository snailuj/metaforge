"""Run the three Inspect tasks on saved replies and check them row by row against
the old harness: june_calls.jsonl for June, edges_r1.jsonl for the harvest.

Writes the .eval logs to --log-dir and a small summary JSON to --summary. Exits
non-zero if any row differs or a June kappa differs from its saved result.
"""
from __future__ import annotations

import argparse
import json
import logging
import math
import sys
from pathlib import Path

import inspect_ai
from inspect_ai import eval as inspect_eval
from inspect_ai.log import read_eval_log

sys.path.insert(0, str(Path(__file__).resolve().parent))  # sibling modules

import replay_provider  # noqa: E402,F401  (registers replay/; adds cache_only's dir)
import tasks  # noqa: E402

import cache_only  # noqa: E402

log = logging.getLogger("compare")

JUNE_MODEL = "sonnet"
HARVEST_MODEL = "anthropic/claude-sonnet-4.6"
PRED = {"dead": 0, "live": 1, "abstain": None}
GOLD = {0: "dead", 1: "live"}


def _read_jsonl(path) -> list[dict]:
    return [json.loads(line) for line in Path(path).read_text().splitlines()
            if line.strip()]


def _by_key(rows: list[tuple]) -> dict:
    table = {key: value for key, value in rows}
    if len(table) != len(rows):
        raise ValueError("the old harness's rows repeat a (rep, chain_signature)")
    return table


def june_expected(calls: list[dict], run: str) -> dict:
    """{(rep, signature): (verdict, gold label)}"""
    return _by_key([((c["rep"], c["chain_signature"]), (c["pred"], GOLD[c["gold"]]))
                    for c in calls if c["run"] == run])


def harvest_expected(edges: list[dict]) -> dict:
    """One call per pair, and the edge rows carry no gold."""
    return _by_key([((0, e["chain_signature"]), (PRED[e["judge_verdict"]], None))
                    for e in edges])


def row_counts(expected: dict, samples) -> dict:
    got = {(s.metadata["rep"], s.metadata["chain_signature"]): s for s in samples}
    if len(got) != len(samples):
        raise ValueError("the eval log repeats a (rep, chain_signature)")
    shared = expected.keys() & got.keys()
    agree = sum(PRED[got[k].scores["liveness"].value] == expected[k][0] for k in shared)
    return {
        "rows": len(samples),
        "agree": agree,
        "disagree": len(shared) - agree,
        "missing": len(expected.keys() - got.keys()),
        "extra": len(got.keys() - expected.keys()),
        "gold_mismatch": sum(expected[k][1] not in (None, got[k].target) for k in shared),
        "abstain": sum(s.scores["liveness"].value == "abstain" for s in samples),
        "cache_miss": sum(bool(s.metadata.get("cache_miss")) for s in samples),
        "gold_rows": sum(s.target in ("dead", "live")
                         and s.scores["liveness"].value != "abstain" for s in samples),
    }


def _number(value: float) -> float | None:
    return None if math.isnan(value) else value


def run_set(task, args, *, model: str, cache: str, expected: dict,
            saved_kappa: float | None) -> dict:
    name = task.__name__
    [header] = inspect_eval(
        task(samples=str(Path(args.samples_dir) / f"{name}.jsonl")),
        model=f"replay/{model}", model_args={"cache": cache},
        log_dir=args.log_dir, display="none")
    result = read_eval_log(header.location)
    if result.status != "success":
        raise RuntimeError(f"{name}: eval {result.status}: {result.error}")
    metrics = result.results.scores[0].metrics
    out = {"model": f"replay/{model}", **row_counts(expected, result.samples),
           "kappa": _number(metrics["cohen_kappa"].value),
           "accuracy": _number(metrics["gold_accuracy"].value)}
    ok = not any(out[k] for k in ("disagree", "missing", "extra", "gold_mismatch"))
    if saved_kappa is not None:
        out["saved_kappa"] = saved_kappa
        ok = ok and out["kappa"] is not None and math.isclose(
            out["kappa"], saved_kappa, abs_tol=1e-9)
    out["ok"] = ok
    kappa = "n/a" if out["kappa"] is None else f"{out['kappa']:.4f}"
    print(f"PORT {name}: rows={out['rows']} agree={out['agree']} "
          f"disagree={out['disagree']} missing={out['missing']} extra={out['extra']} "
          f"abstain={out['abstain']} kappa={kappa} gold_rows={out['gold_rows']} "
          f"{'OK' if ok else 'FAILED'}")
    return out


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    for flag in ("samples-dir", "june-calls", "june-results", "edges", "june-cache",
                 "harvest-cache", "log-dir", "summary"):
        parser.add_argument(f"--{flag}", required=True)
    args = parser.parse_args(argv)
    cache_only.block_network()
    calls = _read_jsonl(args.june_calls)
    sets = {}
    for task, run in ((tasks.june_old, "old"), (tasks.june_cleaned, "cleaned")):
        saved = json.loads(
            (Path(args.june_results) / f"result_{run}.json").read_text())["kappa"]
        sets[task.__name__] = run_set(
            task, args, model=JUNE_MODEL, cache=args.june_cache,
            expected=june_expected(calls, run), saved_kappa=saved)
    sets["harvest_r1"] = run_set(
        tasks.harvest_r1, args, model=HARVEST_MODEL, cache=args.harvest_cache,
        expected=harvest_expected(_read_jsonl(args.edges)), saved_kappa=None)
    Path(args.summary).write_text(json.dumps(
        {"inspect_ai": inspect_ai.__version__, "sets": sets}, indent=1) + "\n")
    return 0 if all(s["ok"] for s in sets.values()) else 1


if __name__ == "__main__":
    logging.basicConfig(level=logging.ERROR, format="%(levelname)s: %(message)s")
    raise SystemExit(main())
