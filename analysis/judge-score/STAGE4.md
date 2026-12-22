# Stage 4: better features (2026-12-22)

Rules and pass mark: `analysis/judge-score/SPEC4.md`. Results are not in yet: this section was committed before the first model run.

## Spec calls

SPEC4 leaves these open. Each was fixed before any candidate AUC was computed.

| Call | Choice |
|---|---|
| Inner search score | mean of the 5 per-fold AUCs; a tie takes the smallest C; folds shuffled with `random_state=0` |
| Path-Geometry columns | `max_hop_cos`, `mean_hop_cos`, `min_hop_cos`, `std_hop_cos` (spread), `n_hops`, `detour_ratio` (path total over endpoint distance). `path_total_cos` and `endpoint_cos_dist` are not added |
| Path-Geometry join | by chain signature, else the first chain in geometry file order with the same topic and vehicle synset ids |
| Synset ids | the data uses SQLunet ids, not WordNet offsets. Mapped to WordNet 3.0 by identical definition in `baseline_lexicon.sql.gz`, else the closest definition (ratio 0.5 or more) among same-part-of-speech synsets sharing a lemma, else unmapped |
| Taxonomy columns | same lexicographer file; path and Wu-Palmer similarity (noun to noun or verb to verb only); `min_depth` of each (nouns and verbs only); depth gap as vehicle minus topic |
| Word-Frequency words | the topic and vehicle words as graded; gap as vehicle minus topic; a word `wordfreq` does not list keeps its 0 |
| Pair table | the 19 Dec gold construction and feature lookup, unchanged; training words from `verdicts_r1b.jsonl` |
