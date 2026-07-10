# Block 3 step 1 — endpoint judge-harvest + first completion signal (2026-07-10)

*Autonomous continuation post-Phrase-as-Node. Plan: `docs/superpowers/plans/2026-07-10-block3-endpoint-harvest.md`. Runner: `harvest_edges.py` + `run_harvest_r1.py` (judge-harness); adapter + curve on the completion-harness worktree.*

## Harvest r1

- **876 edges banked** (curated cohort, 89 topics, ~9.8 vehicles/topic) with full judge provenance; v6 persona, few-shot k=6 from the current gold (frozen-eval + sense-suspect guards on), OpenRouter Sonnet, content-addressed cache.
- **⚠️ OpenRouter credits EXHAUSTED mid-run** — 195 trailing 402s (all skip-not-write → resumable), clean cap-stop at est $14.99. Actual spend ≈ $12 (876 calls). **The account is empty: all further judge work (harvest resume, κ re-baselines) is blocked until top-up.**
- Sanity gate: **51.9% live** (per-topic median 0.50; 1 all-live + 1 all-dead topic of 89 — discriminating, no mode collapse). ~10-15pp hotter than the operator-gold band (~35-40%): consistent with v6's known false-live lean (batch-3 clean subset) on a premium cohort. PASSED with this calibration caveat attached.

## First completion signal — cascade features DO predict judge-liveness

`edges_to_verdicts.py` (vec: edges skipped visibly, 12/876) → `extract_cascade_features.py` (864 pairs, 0 unresolvable) → `learning_curve.py` (20×5 topic-grouped CV):

| model | AUC | 95% band | separation |
|---|---|---|---|
| null | 0.500 | — | +0.000 |
| cascade_only (shipped scalar) | 0.589 | [0.521, 0.662] | +0.023 |
| **full (15 cascade features)** | **0.695** | **[0.619, 0.765]** | **+0.126** |

- **The June result is reversed at scale**: on n≈89 operator gold, cascade features measured at chance; on n=864 judge labels the full model is decisively above chance. The June null was (at least partly) a power problem.
- **Honest framing — this is completion-of-the-JUDGE:** the labels are v6 Sonnet's, who agrees with the operator at κ 0.524. The distillation chain is features →(AUC 0.70)→ judge →(κ 0.52)→ operator. Right direction for the forge-gating bootstrap; not yet a claim about operator taste.
- **Both curves are FLAT** (train-size 0.680→0.695 over 276→691; topic-breadth 0.675→0.695 over 29→89): more labels of this kind buy little. **The binding constraint is feature expressiveness, not label count.**

## What this changes

1. **Don't resume the harvest for AUC's sake.** Resume it when completion needs *coverage* (more topics/edges to complete over), not to lift the curve.
2. **The next completion lever is features**: path geometry (`max_hop_cos`) — which is exactly what the Step-Snap Audit + operator sense-ticks (Phrase-as-Node fan) unlock on the now-clean v2 steps. The programme's declared order (steps sense-clean → Path Completion) is corroborated by this measurement.
3. The `cascade_only` 0.589 says the shipped forge scalar is a weak-but-real liveness prior — consistent with the "cascade = cold-start filter, LLM-graph carries the positive signal" framing.

## Artifacts

- `judge-harness:data-pipeline/output/edge_harvest/{edges_r1.jsonl, harvest_r1_cache.jsonl}`
- `completion-harness:data-pipeline/output/edge_harvest/{verdicts_r1, features_r1, curve_r1.json}`
- Harvest rows are supervision substrate — **never merged into the operator gold** (adapter records are `judged_by=judge_*`).

## Operator to-dos when back

1. **Top up OpenRouter** (blocks harvest resume + κ re-baselines).
2. P-a-N cutover (runbook: `docs/inbox/2026-07-10-phrase-as-node-build.md`).
3. Batch 4 + re-grade walk (27 rows) → measures the P-a-N success criteria.

## Addendum (2026-07-11) — resume to n=1,947; conclusions harden

Post top-up resume banked +1,071 edges (0 errors; total 1,947/4,390, 197 topics). Re-run at n=1,920 synset-resolved:

| model | AUC | band |
|---|---|---|
| cascade_only | **0.534** | [0.476, 0.582] |
| full | **0.682** | [0.627, 0.735] |

- **Flat curve CONFIRMED at 2.2× the data** (0.675→0.682 over 614→1,536 train; tighter band around the same value). Feature expressiveness is the binding constraint — measured, twice.
- **New finding: the shipped cascade scalar decays to near-chance off the curated cohort** (0.589 curated-only → 0.534 mixed; `gate_dropped` 206→693 on spike-era pairs). The production hard-gate is tuned to curated-style topics.
- Tranche note: edges 1–876 were judged with the pre-cutover gloss map, 877+ with the regenerated 6,611-row map (minor context heterogeneity; cache keys prevent accidental re-scoring).
- κ post-cutover gate PASSED: 0.501 [0.423, 0.645] vs 0.524 pre — bands coincide; residual drift is the 27 sense-corrected gold rows, self-healing via the re-grade batch.
