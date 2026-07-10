"""Harvest run r1 — curated + spike cohorts, v6 judge, $15 hard cap.

Reads the migrated chain.v2 corpus (pan_migration), attaches chain context +
glosses, scores endpoint pairings with the calibrated Stage-2 v6 judge
(OpenRouter Sonnet, few-shot k=6 from the current gold, frozen-eval excluded),
and appends to data-pipeline/output/edge_harvest/edges_r1.jsonl. Idempotent —
re-running resumes past scored signatures. Missing glosses for noun-prior-changed
senses degrade to None (steps carry their own emitted gloss)."""
from __future__ import annotations

import logging
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")

import harvest_edges as he
import judge_corpus as jc
import judge_harness as jh
import judge_stage2 as js2

sys.path.insert(0, "/home/agent/projects/metaforge/.worktrees/stock-gen/lib")
import openai_client

PM = "/home/agent/projects/metaforge/.worktrees/phrase-as-node/data-pipeline/output/pan_migration"
GD = "/home/agent/projects/metaforge/.worktrees/grading-data/data-pipeline/grading"
GOLD = f"{GD}/judgements_provisional.jsonl"
QUAR = str(Path(__file__).resolve().parent.parent / "grading" / "gold_sense_suspect.jsonl")
GLOSSES = f"{GD}/chain_glosses_provisional.jsonl"
OUT = str(Path(__file__).resolve().parent.parent / "output" / "edge_harvest" / "edges_r1.jsonl")

SLUG = "anthropic/claude-sonnet-4.6"
PERSONA = "v6"          # judge_stage2 @ 82384a07 (rarity-balance)
SEED = 0
COST_CAP_USD = 15.0
EST_COST_PER_CALL = 0.014   # conservative: ~3-4k tok in / ~150 out, Sonnet via OpenRouter

# Curated first (sense-cleanest, product-core emotional topics), then spike.
CORPUS = [f"{PM}/chain-topics_curated_v2.jsonl",
          f"{PM}/chain-topics_spike_r1_v2.jsonl",
          f"{PM}/chain-topics_spike_r2_v2.jsonl"]


def main() -> int:
    key = Path(os.path.expanduser("~/.openrouter_api_key")).read_text().strip()

    def or_pj(prompt, model):
        return openai_client.prompt_json(
            prompt, model=model, base_url="https://openrouter.ai/api/v1",
            api_key=key, reasoning={"enabled": False}, max_tokens=512, max_retries=3)

    gold_rows = jh._load_rows("liveness", GOLD, GD, sense_suspects=QUAR,
                              gold_since="2026-06-11",
                              frozen_eval=jh._default_frozen_eval(None, GD))
    few = jh.select_few_shot(gold_rows, k=6, seed=SEED, balance_key="y_live")
    assert not any(ex.get("frozen_eval") for ex in few), "frozen-eval leaked into few-shot"

    chains = he.load_corpus(CORPUS)
    rows = jc.attach_chain_context(chains, chains, GLOSSES)
    print(f"corpus: {len(rows)} chains ({sum(r['chain_missing'] for r in rows)} context-missing)")

    judge = js2.make_judge(model=SLUG, prompt_fn=or_pj,
                           cache_path=str(Path(OUT).parent / "harvest_r1_cache.jsonl"))
    stats = he.harvest(rows, judge, few_shot=few, out_path=OUT,
                       cost_cap_usd=COST_CAP_USD, est_cost_per_call=EST_COST_PER_CALL,
                       model=SLUG, persona_version=PERSONA, few_shot_seed=SEED, run="r1")
    print(f"RESULT {stats}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
