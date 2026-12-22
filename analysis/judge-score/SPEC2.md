# Stage 2 spec: honest numbers (written 2026-12-22, before any Stage 2 run)

This file is the pass marks and the scoring rules. It is committed before any Stage 2 figure is computed. A second agent codes the scoring from this file alone and must get the same figures.

## Pass marks

Set before running. Each is read off the 95% topic interval, never the point.

| Id | Figure | Pass mark |
|---|---|---|
| Judge-Clears-June-Gate | judge kappa against gold, frozen rows only | interval lower end at or above 0.30 (the June plan's Stage 2 gate, `docs/plans/2026-06-10-judge-harness-plan.md` on `metaphor-graph/judge-harness`) |
| Judge-Not-Inflated-By-Tuning | judge kappa, frozen rows minus non-frozen rows | interval contains 0 (frozen rows score no worse than rows that could reach the examples) |
| Features-Beat-Chance | 19 Dec AUC, judge-trained model on gold | interval lower end above 0.50, on all gold and on frozen gold alone |

A failed pass mark is a result. It is reported, not retuned.

## Inputs

All from saved files, pinned in `STAGE1.md`. No model calls.

1. June judge calls. Replay the two June runs (`old` and `cleaned`) with the Stage 1 cache-only replay. Write one row per call to `data/june_calls.jsonl`: `run` (old or cleaned), `rep` (0 to 4), `chain_signature`, `topic` (topic synset id), `gold` (1 live, 0 dead), `pred` (1, 0, or null for an abstention), `frozen` (bool).
2. 19 Dec AUC scores. From the Stage 1 AUC run, write one row per gold pair to `data/auc_scores.jsonl`: `chain_signature`, `topic`, `y`, `score` (judge-trained model probability, gold topics removed from training), `frozen`.
3. Frozen rows. A signature is frozen if any row of `guided_walk_provisional.jsonl` (grading-data, the gold pin used for that figure) has that `chain_signature` and `cohort == "eval"`. This is `frozen_eval_signatures` in `data-pipeline/scripts/judge_corpus.py` on `metaphor-graph/judge-harness`.
4. July reported confusion matrix, from `docs/inbox/2026-07-12-regrade-fold-kappa.md` on `metaphor-graph/judge-harness`, for the 0.524 pre-cutover run.

## Statistics

- Kappa is Cohen's kappa over calls (each repeat's call is a row), abstentions dropped and counted. Also report it over pairs, taking each pair's majority vote across repeats (ties count as an abstention).
- AUC is the Mann-Whitney AUC over pairs.
- Topic interval: `rng = numpy.random.default_rng(0)`. Sort the distinct topic ids as strings. For b in 1..2000: draw `idx = rng.integers(0, T, T)`; take every row of each drawn topic, once per draw; compute the statistic. A draw whose statistic is undefined (one class in gold or in pred) is skipped and counted. Report the 2.5th and 97.5th percentiles (`numpy.percentile`, default linear method) of the defined draws, the count skipped, the point on all rows, the number of rows, pairs and topics.
- One fresh `default_rng(0)` per figure, so figures do not depend on their order.
- Paired differences (frozen minus non-frozen): in each draw, compute both statistics on the drawn rows split by `frozen`; skip the draw if either is undefined.

## Figures to report

| Id | What |
|---|---|
| June-Kappa-All | June kappa, each run, all rows, calls and pairs |
| June-Kappa-Frozen | the same, frozen rows only |
| June-Kappa-Nonfrozen | the same, non-frozen rows only |
| June-Frozen-Minus-Nonfrozen | paired difference, each run |
| AUC-All | 19 Dec AUC, all gold, with topic interval |
| AUC-Frozen | the same, frozen gold only |
| AUC-Nonfrozen | the same, non-frozen gold only |
| July-Kappa-Width | an interval for 0.524 from its confusion matrix alone, see below |
| Tuning-Optimism | what six prompt revisions against one gold do to 0.524, see below |

## July-Kappa-Width

The July per-call replies are lost (`STAGE1.md`), so a topic interval cannot be drawn. Divide the pooled confusion matrix by 5 to get per-pair counts over the 38 pairs (round to whole pairs, keeping the margins of 22 dead and 16 live). Draw 2000 multinomial resamples of 38 pairs from those cell shares with `default_rng(0)`, compute kappa on each, report the 2.5th and 97.5th percentiles. Label it as narrower than the truth: it treats pairs as independent and ignores topic clustering and the five repeats.

## Tuning-Optimism

State, in one plain paragraph, that the persona was edited after disagreements with the same gold it was scored on, list the commits (`STAGE1.md` and `metaphor-graph/judge-harness` history of `judge_stage2.py`), and give one number: if six prompt versions had equal true kappa and each measured kappa had the sampling spread of July-Kappa-Width (standard deviation of its resamples), the expected best of six exceeds the truth by that standard deviation times 1.267 (the mean of the largest of six standard normal draws). Say that correlated versions inflate less, and that this is a size check, not a correction.

## Output

`STAGE2.md` with one table per figure group, and `data/stage2_figures.json` holding every number above under its id. The second agent writes its own `figures.json` from this spec and the input files; the two must agree to 4 decimal places.
