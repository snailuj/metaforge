# Re-grade fold + post-correction κ (2026-07-12)

*The 27-row `2026-07-11-regrade` guided-walk batch (sense-suspect gold, re-graded BLIND under the corrected chain.v2 senses) folded and re-baselined.*

## Consistency (prior verdict vs fresh blind re-grade)

**20/27 agree (74%); 7 flipped.** The flips are overwhelmingly sense-corrections, not taste drift — nearly all dead/irrelevant → live once the word was read in its intended sense:
- `omen→fissure` (the "fissure = sharp explosive sound" mis-snap) dead→live
- `facade→livery` (the thread's origin case) dead→live
- `deficit→quicksand`, `allegiance→suture`, `whisper→vellum`, `cadence→platen` (irrelevant→live), `tension→vocal cord` (live→irrelevant).

26% flip rate = a clean real-world instance of the ~1-in-4 intra-rater wobble (human self-agreement ceiling ~0.47).

## Quarantine outcome

- **15/27 now CLEAN** (no `bad_sense` after re-grade) → rejoin the liveness gold.
- **12/27 still `bad_sense`-tagged** → stay auto-quarantined (`drop_bad_sense_tagged`). Julian confirms the snap is *still* wrong even post-migration — consistent with migration fixing only cross-POS, not wrong-NOUN-sense.
- External suspects `ambush→fault` + `optics→eye` marked `regraded_still_suspect` (corroborated wrong; stay excluded).

## κ re-baseline (v6, LOTO k6×5, OpenRouter Sonnet)

| stage | κ | 95% band | topics | confusion |
|---|---|---|---|---|
| pre-cutover (old senses) | 0.524 | [0.442, 0.645] | 47 | [[103,7],[35,45]] |
| post-cutover (corrected senses, old verdicts) | 0.501 | [0.423, 0.645] | 47 | [[102,8],[36,44]] |
| **post-regrade (corrected senses + verdicts)** | **0.515** | **[0.451, 0.551]** | **61** | [[101,9],[34,46]] |

**Read:** sense-correction did NOT lift the scalar (0.515 ≈ 0.524, bands overlap) — but it **tightened the band** (upper 0.645→0.551, per-repeat variance ~halved) and **broadened topic coverage 47→61** (healed rows returned). The gold is cleaner and more reliable; the point estimate is now trustworthy.

**Ceiling confirmed:** the judge (0.515) now agrees with the gold about as well as Julian agrees with himself on the same batch (74% raw ≈ κ ~0.45–0.50). Prompt-tuning + gold-cleaning have both plateaued at the human-reliability ceiling. The lever for downstream quality is FEATURES (path geometry — [[metaphor_graph_path_signal]]), corroborated independently by the flat completion curve (`2026-07-10-block3-endpoint-completion-first-signal.md`).

## Still open (P-a-N success criteria)

The `bad_sense ≤10%` target is measured on a FRESH v2 stock batch (batch 4), NOT this re-grade of known-suspects — still pending (and gated on judge credits + operator appetite; the re-grade was gruelling, no rush).
