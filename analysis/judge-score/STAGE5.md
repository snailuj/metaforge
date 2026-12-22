# Stage 5: 60 fresh pairs, marked blind (written 2026-12-22, before any mark)

The owner marks 60 pairs that neither the owner nor the judge has labelled, as live or dead, with no model output in view. The marks are scored once by `stage5/score_marks.py`, which refuses a second run. Nothing is tuned on them.

## Counts (verified by `stage5/select_pairs.py`, summary in `data/stage5_selection.json`)

| Step | Chains | By source (curated_v2 / spike_r1_v2 / spike_r2_v2) |
|---|---|---|
| Pool: the three chain.v2 files | 4,390 | 2,386 / 200 / 1,804 |
| Judge-labelled (edges_r1 1,947; verdicts_r1b 1,920, all inside edges_r1) | 1,947 | |
| Owner-labelled (judgements 295 rows and blind regrades 24 rows, 219 signatures; 132 in the pool) | 132 | |
| Labelled by both | 36 | |
| Labelled by either | 2,043 | |
| Labelled by neither | 2,347 | 439 / 174 / 1,734 |
| less: topic or vehicle has no word id | 47 | |
| less: same (topic id, vehicle id) as a labelled row | 10 | |
| less: word pair shown in an example block | 1 | |
| Eligible | 2,289 | 430 / 155 / 1,704 |
| Eligible topics, counted per file | 244 | 44 / 18 / 182 |
| Picked | 60 | 11 / 5 / 44 |

The claimed "about 2,347 labelled by neither" holds exactly. The 87 owner signatures outside the pool are stock chains.

## Inputs, pinned

| Input | Commit | Path |
|---|---|---|
| Pool | `7669ae5` (phrase-as-node) | `data-pipeline/output/pan_migration/chain-topics_{curated,spike_r1,spike_r2}_v2.jsonl` |
| Judge labels | `6b9992b` (judge-harness), `16c29be` (completion-harness) | `edge_harvest/edges_r1.jsonl`, `edge_harvest/verdicts_r1b.jsonl` |
| Owner labels | `76fe3eb` (grading-data tip) | `data-pipeline/grading/judgements_provisional.jsonl`, `regrades_blind_provisional.jsonl` |
| Meanings, path geometry | `76fe3eb` | `chain_glosses_provisional.jsonl`, `chain_geometry_provisional.jsonl` |

The judgements files on `grading/guided-blind` and `grading/ux-tag-notes-signal` hold no signature missing from grading-data.

## Procedure

1. Drop every pool chain whose signature appears in any judge or owner file (all rows, any label).
2. Drop chains whose topic or vehicle has no word id (vector-only nodes such as `ideas`): with no id, the pair check in step 3 cannot be made.
3. Drop chains whose (topic id, vehicle id) equals that of any judge or owner row.
4. Drop chains whose (topic word, vehicle word) appears in an example block. The blocks, all read at a pinned commit rather than this tree: the persona calibration list (`git show 76fe3eb:data-pipeline/grading/liveness_judge_persona.md`, lines 59 to 64), the judge's dead definition (`git show 6b9992b:data-pipeline/scripts/judge_stage2.py`, line 53: anger/fire and time/money), the chain prompt (`git show 6b9992b:data-pipeline/scripts/run_chain_spike.py`, line 97: anger/fermentation) and the spike 1b few-shot file (`git show 6b9992b:data-pipeline/scripts/spike_1b_gold_examples.json`: love, knowledge and fear with 25 distinct vehicles). The harvest judge's six few-shot rows came from owner gold (`git show 6b9992b:data-pipeline/scripts/run_harvest_r1.py`, line 57), so step 1 covers them. One chain fell here.
5. Split 60 across the three files in proportion to their labelled-by-neither counts (439, 174, 1,734), largest remainder: 11, 5, 44.
6. `numpy.random.default_rng(20261222)`. For each file in the order curated_v2, spike_r1_v2, spike_r2_v2: permute that file's eligible topic ids (sorted first), walk the permutation, skip a topic whose id or word is already taken, and for each kept topic draw one of its eligible chains (sorted by signature) with the same generator. Stop at the quota.

Result: 60 chains, 60 topic ids, 60 topic words. `stage5/test_select_pairs.py` rebuilds the file and checks it is byte-identical.

## What each pair carries (`data/stage5_pairs.jsonl`)

`pair_id` (`p` + first 10 hex digits of the signature), `chain_signature`, `source`, topic and vehicle (`word`, `id`, `kind`, `meaning`), `chain` (each step's `phrase`, `head`, `id`, `meaning`) and `families`. Meanings are the WordNet definitions the grading tool served from `chain_glosses_provisional.jsonl`, not the generator's own step glosses, which the tool never showed. All 120 end words have a meaning; 8 middle steps have none (no id, or no saved definition).

## Which Stage 4 families can score these pairs without the server database

| Family (SPEC4.md) | Pairs | Why |
|---|---|---|
| Path-Geometry | 60 of 60 | committed `chain_geometry_provisional.jsonl` has a row for every pool chain |
| Taxonomy-Distance | not checked | needs each word id matched to WordNet 3.0; no committed id map was found |
| Word-Frequency | not checked | needs only the two words, but the `wordfreq` list was not checked |
| Cascade baseline (the 15 features of 19 Dec) | 0 of 60 | built from the server's `lexicon_v2.db`; unlabelled pairs have no saved cascade features |

No Stage 4 model is saved under `data/stage4_*`, so the only model scored in Part C is Path-Geometry.

## The model scored against the marks (`stage5/model_scores.py`, fit in `data/stage5_model_fit.json`)

Path-Geometry alone: the six Stage 4 path features (max, mean, min and spread of hop cosines, hop count, detour), median impute, standard scale, logistic regression, `max_iter=2000`. Trained on the judge's 1,920 labels in `features_r1b.jsonl` (`16c29be`), the 19 Dec training file, after removing every row on a Stage 5 topic by id or word. None was removed: the judge harvest labelled whole topics, so no topic with a judge label has a chain left to pick. C = 0.01, chosen from {0.01, 0.1, 1, 10} by 5-fold StratifiedGroupKFold over topics (seed 0) on training rows only (inner AUC 0.631). The 60 scores in `data/stage5_model_scores.jsonl` were written and committed before any mark existed.

The training topics are all from curated_v2 (the harvest stopped partway through that file); 49 of the 60 test pairs come from the spike files.
