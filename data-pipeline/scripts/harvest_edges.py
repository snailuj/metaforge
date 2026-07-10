"""Endpoint judge-harvest — Block 3 (First Completion) step 1.

Scores each corpus chain's endpoint pairing live/dead with the calibrated
Stage-2 judge and appends provenance-tagged edge rows: the edge-harvest
substrate for the completion hypothesis ("judged pairing ≡ harvested edge").

Design constraints (plan: docs/superpowers/plans/2026-07-10-block3-endpoint-harvest.md):
- HARD COST CAP via estimated per-call spend — stops cleanly, resume covers the rest.
- Idempotent resume: already-scored signatures are skipped by reading the output.
- A judge error skips the chain WITHOUT writing a row (retryable on resume) —
  a written row is a scored row, never a placeholder.
- Harvest rows NEVER enter the grading gold (supervision substrate only).
"""
from __future__ import annotations

import json
import logging
import os
from pathlib import Path

log = logging.getLogger(__name__)

VERDICT = {1: "live", 0: "dead"}


def edge_row(chain: dict, verdict: int, *, model: str, persona_version: str,
             few_shot_seed: int, run: str) -> dict:
    """Project a judged chain to one provenance-tagged edge row."""
    last = (chain.get("chain") or [{}])[-1]
    vehicle_ref = last.get("node_ref") or (
        f"syn:{chain['vehicle_synset_id']}" if chain.get("vehicle_synset_id") else None)
    return {
        "chain_signature": chain["chain_signature"],
        "topic": chain["topic"],
        "topic_synset_id": chain.get("topic_synset_id"),
        "vehicle": chain["vehicle"],
        "vehicle_synset_id": chain.get("vehicle_synset_id"),
        "vehicle_node_ref": vehicle_ref,
        "judge_verdict": VERDICT[int(verdict)],
        "judge_model": model,
        "persona_version": persona_version,
        "few_shot_seed": few_shot_seed,
        "scored_at_run": run,
    }


def load_corpus(paths: list[str]) -> list[dict]:
    """Read chain JSONL files, dedupe by signature (first seen wins)."""
    by_sig: dict[str, dict] = {}
    for p in paths:
        for line in open(p):
            line = line.strip()
            if not line:
                continue
            try:
                r = json.loads(line)
            except json.JSONDecodeError:
                log.warning("load_corpus: malformed line in %s — skipped", p)
                continue
            sig = r.get("chain_signature")
            if sig and sig not in by_sig:
                by_sig[sig] = r
    return list(by_sig.values())


def _already_scored(out_path: str) -> set[str]:
    if not os.path.exists(out_path):
        return set()
    sigs = set()
    for line in open(out_path):
        line = line.strip()
        if not line:
            continue
        try:
            sigs.add(json.loads(line)["chain_signature"])
        except (json.JSONDecodeError, KeyError):
            log.warning("resume: malformed edge row in %s — ignored", out_path)
    return sigs


def harvest(chains: list[dict], judge, *, few_shot: list[dict], out_path: str,
            cost_cap_usd: float, est_cost_per_call: float, model: str,
            persona_version: str, few_shot_seed: int, run: str) -> dict:
    """Score chains until done or the cost cap is hit. Returns run stats.

    `judge(few_shot, row) -> 1|0` — the same call shape as the harness axes;
    `row` must already carry the chain context the judge prompt renders.
    """
    done = _already_scored(out_path)
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    stats = {"scored": 0, "skipped": 0, "errors": 0, "capped": False,
             "est_spend_usd": 0.0}
    with open(out_path, "a", encoding="utf-8") as fh:
        for chain in chains:
            if chain["chain_signature"] in done:
                stats["skipped"] += 1
                continue
            if stats["est_spend_usd"] + est_cost_per_call > cost_cap_usd:
                stats["capped"] = True
                log.info("harvest: cost cap %.2f reached after %d calls — stopping",
                         cost_cap_usd, stats["scored"])
                break
            stats["est_spend_usd"] += est_cost_per_call
            try:
                verdict = judge(few_shot, chain)
            except Exception as exc:  # judge/transport errors: retryable on resume
                stats["errors"] += 1
                log.warning("harvest: judge error on %s -> %s: %s — not written",
                            chain.get("topic"), chain.get("vehicle"), exc)
                continue
            fh.write(json.dumps(edge_row(
                chain, verdict, model=model, persona_version=persona_version,
                few_shot_seed=few_shot_seed, run=run)) + "\n")
            fh.flush()
            os.fsync(fh.fileno())
            stats["scored"] += 1
    log.info("harvest: scored=%d skipped=%d errors=%d capped=%s est_spend=%.2f",
             stats["scored"], stats["skipped"], stats["errors"],
             stats["capped"], stats["est_spend_usd"])
    return stats
