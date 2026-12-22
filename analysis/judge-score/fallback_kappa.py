"""Fallback figure: kappa between the committed harvest verdicts (edges_r1.jsonl,
persona v6, one fixed few-shot block) and the gold, on the chains both cover.

This is NOT the July kappa: different items, one judge call per item instead of
five leave-one-topic-out calls.
"""
from __future__ import annotations

import argparse
import json
import logging
import sys
from pathlib import Path

from sklearn.metrics import cohen_kappa_score, confusion_matrix

log = logging.getLogger("fallback_kappa")

_VERDICT = {"dead": 0, "live": 1}


def overlap_kappa(gold_rows: list[dict], edges: list[dict], *,
                  exclude_signatures: set[str]) -> dict:
    """Join on chain_signature, skipping chains the judge saw as examples."""
    verdicts = {e["chain_signature"]: e["judge_verdict"] for e in edges}
    shared = [r for r in gold_rows if r["chain_signature"] in verdicts]
    scored = [r for r in shared if r["chain_signature"] not in exclude_signatures]
    if not scored:
        raise ValueError("no chain has both a gold verdict and a judge verdict")
    truth = [r["y_live"] for r in scored]
    judged = [_VERDICT[verdicts[r["chain_signature"]]] for r in scored]
    return {
        "n": len(scored),
        "topics": len({r["topic_synset_id"] for r in scored}),
        "excluded": len(shared) - len(scored),
        "confusion": confusion_matrix(truth, judged, labels=[0, 1]).tolist(),
        "kappa": float(cohen_kappa_score(truth, judged, labels=[0, 1])),
    }


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--scripts", required=True, help="judge-harness data-pipeline/scripts")
    p.add_argument("--edges", required=True, help="harvest edges_r1.jsonl")
    p.add_argument("--quarantine", required=True, help="gold_sense_suspect.jsonl")
    p.add_argument("--fewshot-grading-dir", required=True,
                   help="grading dir the harvest drew its few-shot block from")
    p.add_argument("--gold-grading-dir", required=True,
                   help="grading dir to score against")
    args = p.parse_args(argv)
    sys.path.insert(0, args.scripts)
    import judge_harness as jh

    def gold_rows(grading_dir, since="2026-06-11"):
        return jh._load_rows(
            "liveness", f"{grading_dir}/judgements_provisional.jsonl", None,
            args.quarantine, since, jh._default_frozen_eval(None, grading_dir))

    shown = {r["chain_signature"] for r in jh.select_few_shot(
        gold_rows(args.fewshot_grading_dir), k=6, seed=0, balance_key="y_live")}
    edges = [json.loads(line) for line in Path(args.edges).read_text().splitlines()
             if line.strip()]
    for label, since in (("July filters", "2026-06-11"), ("no vintage floor", "")):
        got = overlap_kappa(gold_rows(args.gold_grading_dir, since), edges,
                            exclude_signatures=shown)
        print(f"FALLBACK, not the July kappa ({label}): kappa={got['kappa']:.3f} "
              f"n={got['n']} topics={got['topics']} confusion={got['confusion']} "
              f"few_shot_excluded={got['excluded']}")
    return 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.ERROR, format="%(levelname)s: %(message)s")
    raise SystemExit(main())
