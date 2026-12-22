# Stage 4: better features (2026-12-22)

No. None of the three feature families beats the 19 Dec judge-trained model on the 190 gold pairs. All three fail [Family-Beats-Baseline](SPEC4.md#pass-mark), and no point difference is above zero.

Rules and pass mark: `analysis/judge-score/SPEC4.md`. Stages 1 and 2: `STAGE1.md`, `STAGE2.md`.

## Results

```
AUC minus baseline on the 190 gold pairs: 95% interval (=), 98.33% (-), point (o)

                         -0.08           -0.04             0             +0.04
Path-Geometry                                  -========o==|====--
Taxonomy-Distance                       ---================o================----
Word-Frequency        -----======================o=========|============----
All-Families        ------=======================o=========|===========---
```

| Model | AUC | 95% interval | Difference | 95% of difference | 98.33% of difference | C | Verdict |
|---|---|---|---|---|---|---|---|
| Baseline-Fixed-C1 | 0.6863 | [0.612, 0.761] | +0.0035 | [-0.007, +0.016] | [-0.010, +0.019] | 1 | reference |
| Baseline | 0.6828 | [0.608, 0.754] |  |  |  | 0.01 | comparator |
| Path-Geometry | 0.6747 | [0.603, 0.746] | -0.0081 | [-0.027, +0.009] | [-0.031, +0.014] | 0.01 | FAIL |
| Taxonomy-Distance | 0.6827 | [0.610, 0.749] | -0.0001 | [-0.039, +0.039] | [-0.048, +0.051] | 0.01 | FAIL |
| Word-Frequency | 0.6578 | [0.564, 0.750] | -0.0250 | [-0.081, +0.030] | [-0.094, +0.040] | 1 | FAIL |
| All-Families | 0.6587 | [0.571, 0.737] | -0.0241 | [-0.082, +0.027] | [-0.097, +0.035] | 0.01 | no pass mark |

190 gold pairs, 95 topics, 1,426 training pairs with the gold topics removed. Every interval is the Stage 2 topic bootstrap, 2000 draws, the same draws for every model. No draw was skipped.

- The 19 Dec figure reproduces inside this harness: at C=1 the AUC is 0.6863 [0.612, 0.761] and all 190 scores equal `data/auc_scores.jsonl` exactly.
- The comparator is 0.6828, not 0.686, because the SPEC4 nested search picks C=0.01 for the baseline.
- On the training rows, the inner search rated every family above the baseline (mean fold AUC: baseline 0.7005, Path-Geometry 0.7082, Taxonomy-Distance 0.7069, Word-Frequency 0.7292, all families 0.7374). None of those gains appears on gold.
- A small gain is not ruled out. The 95% upper ends are +0.009 (Path-Geometry), +0.039 (Taxonomy-Distance) and +0.030 (Word-Frequency).

## Coverage

| Family | Train (1,426) | Gold (190) | Notes |
|---|---|---|---|
| Path-Geometry | 1,426 | 132 | train all joined by signature; gold 124 by signature, 8 by pair, 58 none |
| Taxonomy-Distance | 1,411 | 190 | covered means both synsets mapped; 15 gold pairs have no path or Wu-Palmer similarity |
| Word-Frequency | 1,423 | 185 | uncovered means one word is not in `wordfreq` (the 5 gold pairs share the topic `insensitiveness`) |

- Path-Geometry was tested with 58 of 190 gold pairs median-imputed. All 58 are chains from the stock set, for which no geometry is committed. Its FAIL says less than the other two.
- Synset ids: 1,204 mapped by identical definition, 24 by closest definition, 4 unmapped (`data/stage4_synset_map.jsonl`).

## Rebuild

From a clone, with everything else:

    analysis/judge-score/reproduce.sh

From the saved files only, with no database, git history or WordNet (needs `requirements.lock.txt`):

    python analysis/judge-score/stage4/score.py --saved analysis/judge-score/data/auc_scores.jsonl

| File in `data/` | Holds |
|---|---|
| `stage4_rows.jsonl` | 2,110 pairs (1,920 judge, 190 gold) with words, ids, label and the 15 cascade features |
| `stage4_features_<family>.jsonl` | one row per pair for `path_geometry`, `taxonomy_distance`, `word_frequency` |
| `stage4_synset_map.jsonl` | each SQLunet synset id, its WordNet 3.0 synset and how it was matched |
| `stage4_scores.jsonl` | every model's score for each gold pair |
| `stage4_figures.json` | the figures above, coverage and inner-search AUCs |

The WordNet 3.0 data is downloaded from the `nltk_data` repository and checked against a pinned SHA-256.

## Spec calls

SPEC4 leaves these open. All but the last were committed before any candidate AUC was computed.

| Call | Choice |
|---|---|
| Inner search score | mean of the 5 per-fold AUCs; a tie takes the smallest C; folds shuffled with `random_state=0` |
| Path-Geometry columns | `max_hop_cos`, `mean_hop_cos`, `min_hop_cos`, `std_hop_cos` (spread), `n_hops`, `detour_ratio` (path total over endpoint distance). `path_total_cos` and `endpoint_cos_dist` are not added |
| Path-Geometry join | by chain signature, else the first chain in geometry file order with the same topic and vehicle synset ids |
| Synset ids | the data uses SQLunet ids, not WordNet offsets. Mapped to WordNet 3.0 by identical definition in `baseline_lexicon.sql.gz`, else the closest definition (ratio 0.5 or more) among same-part-of-speech synsets sharing a lemma, else unmapped |
| Taxonomy columns | same lexicographer file; path and Wu-Palmer similarity (noun to noun or verb to verb only); `min_depth` of each (nouns and verbs only); depth gap as vehicle minus topic |
| Word-Frequency words | the topic and vehicle words as graded; gap as vehicle minus topic; a word `wordfreq` does not list keeps its 0 |
| Pair table | the 19 Dec gold construction and feature lookup, unchanged; training words from `verdicts_r1b.jsonl` |
| Bootstrap topic (made explicit after the first run) | the topic synset id, as in Stage 2 |

The first run drew topic words instead of synset ids (92 groups, not 95). The C=1 interval then read [0.610, 0.758] against Stage 2's [0.612, 0.761], which showed the error. It is fixed. AUCs, differences and verdicts did not change.

## Prove-test

`prove_break.py` on the Stage 4 tests: 73 breaks, all red. Line numbers refer to the code at the time of the run. The test that missed the topic-word error used one column as both word and id; it now uses distinct ones, and the break `grouped by topic word` turns it red.

```
test_path_features_are_the_hop_figures_and_the_detour
  red  stage4/features.py:26  break-1.patch  (detour inverted)
  red  stage4/features.py:27  break-2.patch  (min column read from max)
test_detour_is_missing_without_an_endpoint_distance
  red  stage4/features.py:26  break-1.patch  (endpoint not guarded)
test_no_geometry_row_gives_every_feature_missing
  red  stage4/features.py:23  break-1.patch  (missing geometry gives no columns)
test_lookup_takes_the_signature_before_the_pair
  red  stage4/features.py:47  break-1.patch  (signature ignored)
test_lookup_falls_back_to_the_first_geometry_chain_of_the_pair
  red  stage4/features.py:44  break-1.patch  (last chain of the pair wins)
  red  stage4/features.py:50  break-2.patch  (pair join labelled signature)
test_lookup_reports_none_for_an_unknown_pair
  red  stage4/features.py:49  break-1.patch  (pair key unordered)
test_lookup_never_joins_on_an_empty_synset_id
  red  stage4/features.py:43  break-1.patch  (empty ids joined)
test_taxonomy_reads_each_relation_from_the_topic_side
  red  stage4/features.py:64  break-1.patch  (path from vehicle side)
  red  stage4/features.py:65  break-2.patch  (wup from vehicle side)
  red  stage4/features.py:68  break-3.patch  (gap sign reversed)
test_same_lexicographer_file_is_one
  red  stage4/features.py:63  break-1.patch  (lexfile ignored)
test_no_similarity_across_parts_of_speech_but_both_depths_stay
  red  stage4/features.py:60  break-1.patch  (pos equality not required)
test_adjectives_have_no_depth_or_similarity
  red  stage4/features.py:59  break-1.patch  (adjective depth kept)
test_an_unmapped_side_leaves_every_taxonomy_feature_missing
  red  stage4/features.py:58  break-1.patch  (unmapped gives no columns)
test_lexicon_dump_gives_pos_definition_and_lemmas_of_wanted_ids
  red  stage4/features.py:74  break-1.patch  (quotes left doubled)
  red  stage4/features.py:78  break-2.patch  (unwanted synsets kept)
  red  stage4/features.py:82  break-3.patch  (lemmas unsorted)
test_maps_on_an_identical_definition_ignoring_punctuation
  red  stage4/features.py:86  break-1.patch  (punctuation significant)
test_shared_definition_is_settled_by_the_shared_lemma
  red  stage4/features.py:109  break-1.patch  (shared lemma not consulted)
test_reworded_definition_maps_to_the_closest_synset_sharing_a_lemma
  red  stage4/features.py:116  break-1.patch  (furthest definition chosen)
  red  stage4/features.py:13  break-2.patch  (threshold almost exact)
test_a_distant_definition_stays_unmapped
  red  stage4/features.py:13  break-1.patch  (no threshold)
test_the_other_part_of_speech_never_matches
  red  stage4/features.py:106  break-1.patch  (lemma candidates ignore pos)
test_satellite_adjectives_count_as_adjectives
  red  stage4/features.py:90  break-1.patch  (satellite kept apart)
test_frequency_gap_is_vehicle_minus_topic
  red  stage4/features.py:127  break-1.patch  (gap sign reversed)
test_frequency_reads_underscored_lemmas_as_phrases
  red  stage4/features.py:126  break-1.patch  (underscore kept)
test_inner_folds_keep_each_topic_whole
  red  stage4/model.py:30  break-1.patch  (folds ignore topics)
test_c_is_the_best_mean_fold_auc_on_the_training_rows
  red  stage4/model.py:29  break-1.patch  (other fold seed)
  red  stage4/model.py:49  break-2.patch  (accuracy instead of AUC)
  red  stage4/model.py:39  break-3.patch  (no scaling)
  red  stage4/model.py:38  break-4.patch  (mean imputation)
  red  stage4/model.py:17  break-5.patch  (grid without 0.01)
test_scores_come_from_the_chosen_c_refitted_on_all_training_rows
  red  stage4/model.py:53  break-1.patch  (refit at C=1)
test_a_fixed_c_skips_the_search
  red  stage4/model.py:55  break-1.patch  (fixed C ignored)
test_test_labels_never_choose_anything
  red  stage4/model.py:44  break-1.patch  (test rows join training)
test_a_column_with_no_values_is_kept_rather_than_crashing
  red  stage4/model.py:38  break-1.patch  (no imputation)
test_training_rows_lose_every_gold_topic
  red  stage4/model.py:25  break-1.patch  (gold topics stay)
test_paired_bootstrap_matches_a_hand_written_one
  red  stage4/model.py:72  break-1.patch  (grouped by topic word)
  red  stage4/model.py:74  break-2.patch  (other seed)
  red  stage4/model.py:85  break-3.patch  (difference sign reversed)
  red  stage4/model.py:85  break-4.patch  (draws not paired)
  red  stage4/model.py:20  break-5.patch  (Bonferroni over one family)
  red  stage4/model.py:19  break-6.patch  (90 percent interval)
  red  stage4/model.py:87  break-7.patch  (point difference dropped)
test_one_class_draws_are_skipped_and_counted
  red  stage4/model.py:89  break-1.patch  (skips not counted)
test_verdict_needs_the_lower_end_above_zero
  red  stage4/model.py:94  break-1.patch  (zero lower end passes)
  red  stage4/model.py:96  break-2.patch  (Bonferroni interval unread)
test_cascade_features_take_curated_signature_then_harvest_then_pair
  red  stage4/build.py:58  break-1.patch  (harvest signature first)
  red  stage4/build.py:55  break-2.patch  (curated wins the pair)
  red  stage4/build.py:59  break-3.patch  (no pair fallback)
test_pair_rows_carry_label_words_and_the_cascade_features
  red  stage4/build.py:70  break-1.patch  (featureless pair kept)
  red  stage4/build.py:72  break-2.patch  (ids not stringified)
  red  stage4/build.py:28  break-3.patch  (one cascade feature dropped)
test_each_family_file_has_one_row_per_pair_with_its_join
  red  stage4/build.py:85  break-1.patch  (join not recorded)
  red  stage4/build.py:86  break-2.patch  (sides swapped)
  red  stage4/build.py:91  break-3.patch  (words swapped)
test_covered_says_when_a_pair_has_a_family
  red  stage4/build.py:31  break-1.patch  (path always covered)
  red  stage4/build.py:32  break-2.patch  (one mapped side enough)
  red  stage4/build.py:33  break-3.patch  (unlisted word counted)
test_read_jsonl_skips_blank_lines
  red  stage4/build.py:39  break-1.patch  (blank lines parsed)
test_training_rows_take_the_vehicle_word_from_the_verdict_of_the_same_chain
  red  stage4/build.py:105  break-1.patch  (vehicle from the first verdict)
test_the_models_are_the_cascade_plus_one_family_and_then_all
  red  stage4/score.py:22  break-1.patch  (all-families drops one)
test_merge_adds_family_columns_to_the_matching_pair
  red  stage4/score.py:33  break-1.patch  (keyed by signature only)
test_merge_refuses_a_pair_missing_from_a_family_file
  red  stage4/score.py:33  break-1.patch  (missing pair ignored)
test_coverage_counts_present_pairs_and_splits_the_geometry_join
  red  stage4/score.py:41  break-1.patch  (dropped pairs counted)
test_saved_scores_that_differ_are_refused
  red  stage4/score.py:51  break-1.patch  (pair set not compared)
  red  stage4/score.py:54  break-2.patch  (any gap allowed)
test_cli_scores_every_model_from_the_saved_files
  red  stage4/score.py:82  break-1.patch  (gold topics stay in training)
  red  stage4/score.py:21  break-2.patch  (family columns not used)
  red  stage4/score.py:102  break-3.patch  (all-families given a verdict)
test_cli_stops_when_the_saved_19_dec_scores_do_not_match
  red  stage4/score.py:119  break-1.patch  (saved file ignored)
```

Not under a unit test: `build.main`, its gold loader and its WordNet loader. The full run checks the gold rows (C=1 scores equal the 19 Dec scores) and prints the synset match counts.
