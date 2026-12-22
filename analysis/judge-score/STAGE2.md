# Stage 2: honest numbers (2026-12-22)

Rules and pass marks: `analysis/judge-score/SPEC2.md`. Stage 1: `analysis/judge-score/STAGE1.md`.

    analysis/judge-score/reproduce.sh

The command runs Stage 1, rewrites `data/june_calls.jsonl` and `data/auc_scores.jsonl`, then writes `data/stage2_figures.json`. It makes no model calls.

## Pass marks

| Id | Mark | Read from | Verdict |
|---|---|---|---|
| Judge-Clears-June-Gate | lower end at or above 0.30 | June-Kappa-Frozen: 0 rows | FAIL (not evaluable) |
| Judge-Not-Inflated-By-Tuning | interval contains 0 | June-Frozen-Minus-Nonfrozen: no frozen side | FAIL (not evaluable) |
| Features-Beat-Chance | lower end above 0.50 on both | AUC-All 0.6122, AUC-Frozen 0.5023 | PASS |

- The two June marks have no interval to read. No June gold signature is in the frozen set, in any of the 6 committed revisions of `guided_walk_provisional.jsonl`. The verdict is not evidence that the judge would fail or pass on frozen rows.
- The June gold rows date to 12 June 2026 or earlier. The guided-walk file, which defines the frozen set, first appears in git on 5 July 2026.
- Features-Beat-Chance passes on the frozen rows by 0.0023. As a check outside the spec, I replaced seed 0 with each of the seeds 0 to 199 for AUC-Frozen: the lower end ran from 0.4895 to 0.5169 (median 0.5047) and was above 0.50 for 130 of the 200. The verdict stays PASS because the spec fixes seed 0, but 41 pairs do not settle it.

## June judge kappa

| Figure | Run | Unit | Point | 95% interval | Rows | Pairs | Topics | Abstained | Draws skipped |
|---|---|---|---|---|---|---|---|---|---|
| June-Kappa-All | old | calls | 0.2966 | [0.0921, 0.4714] | 565 | 113 | 22 | 0 | 0 |
| June-Kappa-All | old | pairs | 0.2895 | [0.0818, 0.4731] | 113 | 113 | 22 | 0 | 0 |
| June-Kappa-All | cleaned | calls | 0.3347 | [0.1294, 0.5105] | 564 | 113 | 22 | 1 | 0 |
| June-Kappa-All | cleaned | pairs | 0.3636 | [0.1548, 0.5413] | 112 | 112 | 22 | 1 | 0 |
| June-Kappa-Frozen | old | calls | n/a | n/a | 0 | 0 | 0 | 0 | 2000 |
| June-Kappa-Frozen | old | pairs | n/a | n/a | 0 | 0 | 0 | 0 | 2000 |
| June-Kappa-Frozen | cleaned | calls | n/a | n/a | 0 | 0 | 0 | 0 | 2000 |
| June-Kappa-Frozen | cleaned | pairs | n/a | n/a | 0 | 0 | 0 | 0 | 2000 |
| June-Kappa-Nonfrozen | old | calls | 0.2966 | [0.0921, 0.4714] | 565 | 113 | 22 | 0 | 0 |
| June-Kappa-Nonfrozen | old | pairs | 0.2895 | [0.0818, 0.4731] | 113 | 113 | 22 | 0 | 0 |
| June-Kappa-Nonfrozen | cleaned | calls | 0.3347 | [0.1294, 0.5105] | 564 | 113 | 22 | 1 | 0 |
| June-Kappa-Nonfrozen | cleaned | pairs | 0.3636 | [0.1548, 0.5413] | 112 | 112 | 22 | 1 | 0 |
| June-Frozen-Minus-Nonfrozen | old | calls | n/a | n/a | 565 | 113 | 22 | 0 | 2000 |
| June-Frozen-Minus-Nonfrozen | old | pairs | n/a | n/a | 113 | 113 | 22 | 0 | 2000 |
| June-Frozen-Minus-Nonfrozen | cleaned | calls | n/a | n/a | 564 | 113 | 22 | 1 | 2000 |
| June-Frozen-Minus-Nonfrozen | cleaned | pairs | n/a | n/a | 112 | 112 | 22 | 1 | 2000 |

- The calls figures on all rows equal the committed results, 0.2966 and 0.3347.
- Every frozen row is absent, so June-Kappa-Nonfrozen equals June-Kappa-All.
- On all rows, the four lower ends run from 0.0818 to 0.1548, all below 0.30. This is not the June mark, which is read on frozen rows.
- Both June runs used the first persona (commit `b4ee9b4`), before any of the edits listed under Tuning-Optimism.

## 19 Dec AUC

| Figure | AUC | 95% interval | Rows | Pairs | Topics | Draws skipped |
|---|---|---|---|---|---|---|
| AUC-All | 0.6863 | [0.6122, 0.7614] | 190 | 190 | 95 | 0 |
| AUC-Frozen | 0.6936 | [0.5023, 0.8672] | 41 | 41 | 41 | 0 |
| AUC-Nonfrozen | 0.6723 | [0.5870, 0.7581] | 149 | 149 | 55 | 0 |

The frozen and non-frozen topic counts add to 96 against 95 in total, because one topic has rows on both sides.

## July-Kappa-Width

| Reported kappa | Rounded pair table (rows gold dead, live; columns judge dead, live) | Kappa of that table | 95% interval | SD of resamples | Rows | Pairs | Topics | Draws skipped |
|---|---|---|---|---|---|---|---|---|
| 0.524 | [[21, 1], [7, 9]] | 0.5449 | [0.2799, 0.7865] | 0.1316 | 38 | 38 | 8 | 0 |

This interval is narrower than the truth. It treats the 38 pairs as independent, ignores that they sit in 8 topics, and ignores the five repeats. The topic count comes from re-running the Stage 1 pair selection, not from the confusion matrix, so `stage2_figures.json` holds null for it. Rounding the table to whole pairs moves its kappa from 0.524 to 0.545, so the interval sits around the higher value.

## Tuning-Optimism

The persona was edited after disagreements with the operator's grades, the same body of grades it was later scored against. The history of `judge_stage2.py` on `metaphor-graph/judge-harness` is `b4ee9b4` (12 June, first version), `373ed63` (3 July, the operator's preamble revision), `f67e3b9` (5 July, prompted by missed live pairs; its commit message, not the persona text, names vertigo, combustion and pendulum), `131feb5` (7 July, prompted by guided-walk turn 1 disagreements on train-cohort rows) and `82384a0` (7 July, prompted by four guided-walk pairs graded live). Three of the 38 pairs behind 0.524 have vehicles that the 5 July commit message names (euphoria to vertigo, euphoria to combustion, anxiety to pendulum; corrected 2026-12-22 after an independent rebuild of the 38). None of the 38 is a guided-walk row, but the 7 July edit `82384a0` cites palimpsest pairs and nostalgia to palimpsest (live) is among the 38, so tuning reached the scored pairs by that route too. If six prompt versions had equal true kappa and each measured kappa had the sampling spread of July-Kappa-Width (SD 0.1316), the expected best of six would exceed the truth by 0.1316 x 1.267 = 0.1668 (rows 38, pairs 38, topics 8). Versions scored on the same pairs are correlated and inflate less. This is a size check, not a correction.

## Spec calls

- Frozen flag for the June rows: the June gold has no `grading-data` pin, so I used the AUC pin `76fe3eb`, which holds all 56 eval signatures. No revision of the file contains a June signature, so the pin does not change a figure.
- The June harness predates `frozen_eval_signatures`. `kappa_replay.frozen_signatures` applies the same rule, and the AUC export uses it too.
- A pass mark with no interval is recorded as `FAIL (not evaluable)`.
- The June marks name no run or unit, so each needs all four (old and cleaned, calls and pairs). The mark's words set the boundaries: at or above 0.30, above 0.50, and 0 inside the interval or on its end.
- A figure with no rows has a null point and interval, 0 rows, pairs and topics, and 2000 skipped draws.
- Abstentions are dropped before rows and topics are counted or drawn. `rows` means scored rows. In the cleaned run, one pair splits 2 to 2 after its abstention, so the pairs figure has 112 pairs and 1 abstention.
- The one-class rule also applies to the point, not only to draws.
- July: the rounded counts are the cell shares, in the order (dead, dead), (dead, live), (live, dead), (live, live). The SD is the population SD (`ddof=0`).
- Tuning-Optimism keeps six versions, as the spec says. The file history shows five. A sixth may be the persona document of 5 June (inferred). With five, the factor would be 1.163 and the excess 0.1531.
- In `stage2_figures.json` each June id nests run, then unit. Each leaf holds `point`, `lo`, `hi`, `skipped`, `n_rows`, `n_pairs`, `n_topics` and `abstained`.

## Prove-test

`prove_break.py` on the new tests. The first pass gave 42 red and 2 green. The two green breaks were findings: the fresh-rng test used a statistic too coarse to notice a shared rng, and the command-line test never read a June figure. Both tests were changed and all their breaks then turned red. Line numbers refer to the code at the time of the run.

First pass:

```
test_kappa_on_a_known_table
  red  analysis/judge-score/stage2_scoring.py:38  /tmp/prove/tmpfox9rha_/break-1.patch  (drop chance correction)
test_kappa_is_undefined_for_one_class
  red  analysis/judge-score/stage2_scoring.py:34  /tmp/prove/tmp44ek8zxb/break-1.patch  (no gold-class check)
  red  analysis/judge-score/stage2_scoring.py:34  /tmp/prove/tmp44ek8zxb/break-2.patch  (no pred-class check)
test_auc_counts_a_tie_as_half
  red  analysis/judge-score/stage2_scoring.py:48  /tmp/prove/tmpn87uarau/break-1.patch  (ties by order)
test_auc_is_undefined_for_one_class
  red  analysis/judge-score/stage2_scoring.py:47  /tmp/prove/tmptvk9g3d5/break-1.patch  (single class scores a half)
test_majority_vote_takes_the_commonest_pred_and_abstains_on_a_tie
  red  analysis/judge-score/stage2_scoring.py:78  /tmp/prove/tmp1mwat_3h/break-1.patch  (tie counts as live)
  red  analysis/judge-score/stage2_scoring.py:74  /tmp/prove/tmp1mwat_3h/break-2.patch  (null pred counted as dead)
test_topic_bootstrap_draws_whole_topics_in_string_order
  red  analysis/judge-score/stage2_scoring.py:94  /tmp/prove/tmprloiww9q/break-1.patch  (numeric topic sort)
  red  analysis/judge-score/stage2_scoring.py:100  /tmp/prove/tmprloiww9q/break-2.patch  (each drawn topic once)
  red  analysis/judge-score/stage2_scoring.py:85  /tmp/prove/tmprloiww9q/break-3.patch  (90 percent interval)
test_each_figure_starts_from_a_fresh_rng
  green  analysis/judge-score/stage2_scoring.py:96  /tmp/prove/tmp51ahh2pq/break-1.patch  (one shared rng)
test_undefined_draws_are_skipped_and_counted
  red  analysis/judge-score/stage2_scoring.py:104  /tmp/prove/tmpvvs0xjr5/break-1.patch  (skips not counted)
test_a_figure_with_no_rows_has_no_interval
  red  analysis/judge-score/stage2_scoring.py:104  /tmp/prove/tmppy1mqp6h/break-1.patch  (empty figure reports no skips)
test_frozen_minus_nonfrozen_is_the_difference_of_the_two_kappas
  red  analysis/judge-score/stage2_scoring.py:63  /tmp/prove/tmpoq94zat2/break-1.patch  (sign reversed)
test_frozen_minus_nonfrozen_needs_both_sides
  red  analysis/judge-score/stage2_scoring.py:63  /tmp/prove/tmpbm7kjoc3/break-1.patch  (missing side counts as zero)
test_june_figures_split_by_run_frozen_flag_and_unit
  red  analysis/judge-score/stage2_scoring.py:112  /tmp/prove/tmpjfgez5nj/break-1.patch  (abstentions not dropped)
  red  analysis/judge-score/stage2_scoring.py:123  /tmp/prove/tmpjfgez5nj/break-2.patch  (runs pooled)
  red  analysis/judge-score/stage2_scoring.py:119  /tmp/prove/tmpjfgez5nj/break-3.patch  (frozen filter ignored)
  red  analysis/judge-score/stage2_scoring.py:124  /tmp/prove/tmpjfgez5nj/break-4.patch  (pairs unit is calls)
test_auc_figures_split_by_frozen_flag
  red  analysis/judge-score/stage2_scoring.py:139  /tmp/prove/tmpac4txipv/break-1.patch  (nonfrozen is frozen)
test_july_width_resamples_the_rounded_pair_table
  red  analysis/judge-score/stage2_scoring.py:148  /tmp/prove/tmpykfxt1wb/break-1.patch  (repeats not divided out)
  red  analysis/judge-score/stage2_scoring.py:157  /tmp/prove/tmpykfxt1wb/break-2.patch  (other seed)
  red  analysis/judge-score/stage2_scoring.py:162  /tmp/prove/tmpykfxt1wb/break-3.patch  (sample sd)
test_tuning_optimism_is_the_sd_times_the_expected_maximum_of_six
  red  analysis/judge-score/stage2_scoring.py:168  /tmp/prove/tmp507rhcdl/break-1.patch  (factor dropped)
test_pass_marks_read_the_interval
  red  analysis/judge-score/stage2_scoring.py:181  /tmp/prove/tmpwtiqmmve/break-1.patch  (gate strictly above)
  red  analysis/judge-score/stage2_scoring.py:185  /tmp/prove/tmpwtiqmmve/break-2.patch  (chance at or above)
  red  analysis/judge-score/stage2_scoring.py:184  /tmp/prove/tmpwtiqmmve/break-3.patch  (upper end unread)
  red  analysis/judge-score/stage2_scoring.py:186  /tmp/prove/tmpwtiqmmve/break-4.patch  (frozen AUC unread)
  red  analysis/judge-score/stage2_scoring.py:174  /tmp/prove/tmpwtiqmmve/break-5.patch  (missing interval passes)
test_june_marks_need_every_run_and_unit
  red  analysis/judge-score/stage2_scoring.py:180  /tmp/prove/tmppge8dzre/break-1.patch  (first run and unit only)
test_cli_writes_one_entry_per_figure_id_from_the_input_files
  green  analysis/judge-score/stage2_scoring.py:238  /tmp/prove/tmpelnbfv_9/break-1.patch  (--june ignored)
  red  analysis/judge-score/stage2_scoring.py:238  /tmp/prove/tmpelnbfv_9/break-2.patch  (--auc ignored)
  red  analysis/judge-score/stage2_scoring.py:221  /tmp/prove/tmpelnbfv_9/break-3.patch  (marks not printed)
test_frozen_signatures_are_the_eval_cohort_only
  red  analysis/judge-score/kappa_replay.py:49  /tmp/prove/tmpl9pmar34/break-1.patch  (cohort ignored)
test_recorder_writes_one_row_per_call_with_repeat_and_abstention
  red  analysis/judge-score/kappa_replay.py:71  /tmp/prove/tmpjzwkg2ve/break-1.patch  (repeat never advances)
  red  analysis/judge-score/kappa_replay.py:58  /tmp/prove/tmpjzwkg2ve/break-2.patch  (abstention recorded as dead)
  red  analysis/judge-score/kappa_replay.py:66  /tmp/prove/tmpjzwkg2ve/break-3.patch  (topic left as given)
  red  analysis/judge-score/kappa_replay.py:67  /tmp/prove/tmpjzwkg2ve/break-4.patch  (gold recorded as pred)
  red  analysis/judge-score/kappa_replay.py:68  /tmp/prove/tmpjzwkg2ve/break-5.patch  (frozen set unread)
test_written_calls_that_total_the_saved_result_pass
  red  analysis/judge-score/kappa_replay.py:88  /tmp/prove/tmpixrfjcpg/break-1.patch  (abstention count unread)
test_written_calls_that_differ_from_the_saved_result_fail
  red  analysis/judge-score/kappa_replay.py:88  /tmp/prove/tmp3dhhd657/break-1.patch  (rows never compared)
test_write_jsonl_round_trips_and_replaces_the_file
  red  analysis/judge-score/kappa_replay.py:96  /tmp/prove/tmp5ywl_nn3/break-1.patch  (appends to the old file)
test_auc_rows_carry_the_listed_fields_in_gold_order
  red  analysis/judge-score/kappa_replay.py:78  /tmp/prove/tmp7wdu84zj/break-1.patch  (score replaced by label)
  red  analysis/judge-score/kappa_replay.py:78  /tmp/prove/tmp7wdu84zj/break-2.patch  (frozen set unread)
```

After the two tests were fixed:

```
test_each_figure_starts_from_a_fresh_rng
  red  analysis/judge-score/stage2_scoring.py:96  /tmp/prove/tmpdhq4um9_/break-1.patch  (one shared rng)
test_cli_writes_one_entry_per_figure_id_from_the_input_files
  red  analysis/judge-score/stage2_scoring.py:238  /tmp/prove/tmppsskje11/break-1.patch  (--june ignored)
  red  analysis/judge-score/stage2_scoring.py:238  /tmp/prove/tmppsskje11/break-2.patch  (--auc ignored)
  red  analysis/judge-score/stage2_scoring.py:221  /tmp/prove/tmppsskje11/break-3.patch  (marks not printed)
```
