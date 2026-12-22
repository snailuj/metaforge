# Stage 4 spec: better features (written 2026-12-22, before any Stage 4 run)

Question: do better features beat the 19 Dec judge-trained model (AUC 0.686 on 190 gold pairs, 95 topics)?

## Families, fixed before running

At most three, tried once each, in this order. No family is added after results are seen.

| Id | Family | Source |
|---|---|---|
| Path-Geometry | hop cosines along the chain (max, mean, min, spread), hop count, detour | committed `chain_geometry_provisional.jsonl` (judge-harness / grading-data); `metaphor_graph_features.py` FEATURE_ORDER on completion-harness for names |
| Taxonomy-Distance | WordNet relations between topic and vehicle synsets: same lexicographer file, path and Wu-Palmer similarity, depth of each, depth gap | NLTK WordNet 3.0 data, offline after one download |
| Word-Frequency | Zipf frequency of topic and vehicle lemmas and their gap | `wordfreq` package data |

If a family cannot be built from saved or downloadable public data, it is recorded as not built, and no substitute is chosen after results are seen.

## Model and split

- Same model as 19 Dec: median impute, standard scale, logistic regression, `max_iter=2000`.
- Baseline = the 15 cascade features. Each candidate = the 15 cascade features plus one family. A last candidate = all built families together, reported but not used for the pass mark.
- Nested split by topic. Outer: train on judge labels with every gold topic removed (as 19 Dec), test on the 190 gold pairs. Inner: choose C from {0.01, 0.1, 1, 10} by 5-fold StratifiedGroupKFold over topics on the training rows only, seed 0. Gold labels never choose anything.
- Pairs without a family's features keep them as missing (median-imputed). Report coverage per family on train and on gold.

## Pass mark

Paired AUC difference, candidate minus baseline, on the 190 gold pairs, with the Stage 2 topic bootstrap (`default_rng(0)`, 2000 draws of topics, same draws for both models, percentile interval).

| Id | Pass mark |
|---|---|
| Family-Beats-Baseline | 95% interval of the paired difference is above zero |

Also report the 98.33% interval (three families, Bonferroni). A family that clears 95% but not 98.33% is reported as weak evidence.

A clear no is a finished stage.

## Saving

Write every feature file and every per-pair score to `analysis/judge-score/data/` so each figure can be rebuilt with no database.
