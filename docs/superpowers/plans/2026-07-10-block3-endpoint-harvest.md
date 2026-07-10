# Block 3 kickoff — Endpoint judge-harvest (First Completion, step 1)

*Autonomous continuation under the operator's 2026-07-10 AFK grant, following the
declared programme order (PIPELINE Active: Stock Run → Remediation →
Phrase-as-Node → **First Completion**). Endpoint Completion is explicitly
allowed to start before the Step-Snap Audit ("could run early"); Path
Completion still waits.*

## Goal

Score every corpus chain's endpoint pairing (topic → vehicle) live/dead with
the calibrated Stage-2 v6 judge, producing the **edge-harvest substrate**
(`metaphor_edges` JSONL) that the completion harness consumes. This is the
"judged pairing ≡ harvested apt-metaphor graph edge" reconciliation made real.

## Scope + budget

- **Input:** the migrated chain.v2 corpus (`pan_migration/*_v2.jsonl`, 7,515
  chains) — start with **spike + curated (2,586 chains)**, the sense-cleanest
  cohort; stock follows only if spend allows.
- **Judge:** Stage-2 v6 persona (judge_stage2, commit 82384a07), few-shot k=6
  from the current gold (frozen-eval excluded — same guards as the harness),
  OpenRouter Sonnet, content-addressed cache, checkpointed + resumable.
- **HARD COST CAP: $15.** In-loop token accounting; the runner stops cleanly at
  the cap (idempotent resume covers the remainder later). Expected ~$6-12 for
  the 2,586.
- **Output:** `data-pipeline/output/edge_harvest/edges_r1.jsonl` — one row per
  chain: `{chain_signature, topic, topic_synset_id, vehicle, vehicle_synset_id,
  vehicle_node_ref, judge_verdict, judge_model, persona_version, few_shot_seed,
  scored_at_run}`. Judge provenance recorded so a future re-harvest under a
  better judge can supersede rows.

## Non-goals (this step)

Path-geometry features (waits on Step-Snap Audit) · any completion modelling
(next step, feeds the existing completion harness) · judge re-tuning (parked at
ceiling) · gold contamination (harvest rows NEVER enter the gold; they are
supervision substrate, spec'd invisible — forge-not-index).

## Steps

1. TDD `harvest_edges.py` on the judge-harness branch: corpus reader (v2-aware,
   reuses judge_corpus loaders) → few-shot judge scorer → checkpoint JSONL
   (append, fsync, skip-already-scored on resume) → cost cap.
2. Run over spike+curated. Sanity: live-rate in a plausible band (operator gold
   runs ~35-40% live on curated-era cohorts; the stock proxy ran ~0.20) —
   escalate in the report if wildly off, don't silently ship.
3. Hand the edge file to the completion harness (next plan doc once edges exist).
