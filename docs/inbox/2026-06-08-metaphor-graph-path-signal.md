# Metaphor-graph path-geometry signal — verified findings (2026-06-08)

Spike report. Question (Julian): the curated graded paths, deduped and linked into the
Metaphor Graph schema — do they give live/dead signal yet? Small sample acknowledged.

## TL;DR

**Yes — one real, new, confound-resistant signal: within a topic, live metaphors take a
path with a bigger single intermediate semantic leap than dead ones.** It is path
*geometry*, not graph *topology* (the graph is too sparse to link yet), and it is genuinely
new — the cascade only ever saw the endpoints.

- Strongest single number: **max_hop_cos within-topic concordance 0.64–0.67**
  (0.674 on 89 pairs; 0.643 on the common 70-pair base shared with std_hop_cos 0.657).
- Cross-topic (the honest generalisation test): **single-feature grouped CV ~0.60**
  (max_hop_cos 0.602 [0.32,0.84], path_total_cos 0.612), permutation **p≈0.15** — above
  chance but underpowered at n=72 / 12 both-class topics.
- The earlier "graph dies cross-topic (AUC 0.454)" was a **wrong test**: a 16-feature
  logistic on ~58 train rows (0.28 feat/row) where 15 weak features swamp the 1–2
  informative ones. Stronger regularisation (C=0.01) doesn't rescue it → noise-swamping,
  not ordinary overfit. **Report single-feature CV, not graph_full.**

## Data

72 graded chains (44 live / 28 dead), 15 topic_synset groups (12 with both classes), base
rate live = 0.611. Verdicts are per-CHAIN (linkage good/bad + metaphor live/dead + tags
leap/padding/bad_head), resolved latest-wins via `grading_io.usable_pairs`. Edges = consecutive
synset pairs in each `chain.v1` path. Centroid hops measured against the typed 646MB
main-checkout `lexicon_v2.db` (81,185 synset_centroids).

## The signal, precisely

The discriminator is the **largest** intermediate hop (`max_hop_cos`) or its dispersion
(`std_hop_cos`, max-minus-mean spread) — a peak/dispersion property, NOT average smoothness
and NOT path length. `mean_hop_cos` (length-normalised average) sits at chance (0.507–0.528)
because averaging dilutes the one big leap. Frame it as **"one big leap"**, not "smooth path".

## Confounds tested and rejected (adversarial audit, 5 auditors + synthesis)

- **Chain length** (more hops → bigger max by chance): REJECTED. Length-matched concordance
  (identical n_hops, 67/89 pairs) = 0.687, *stronger* than unrestricted. Partial corr keeps
  89% of max_hop↔y controlling for n_hops; n_hops↔y collapses controlling for max_hop.
- **Structural tags / bad disambiguation**: correlation is REAL (dead chains carry more leap
  0.214 vs 0.045, more bad_head 0.393 vs 0.227) but the falsification goes the wrong way —
  removing tagged chains *strengthens* concordance 0.674 → 0.851; clean-pair permutation
  p=0.0006. bad_head adds only a +0.04 *symmetric* level-shift (within-topic comparison
  already controls for it). padding is label-neutral (5 live/5 dead).
- **Endpoint re-expression**: REJECTED. After residualising out all linear endpoint
  dependence, within-topic concordance holds at 0.625. endpoint_cos_dist ≡ cascade
  cosine_distance (Pearson 1.000000, max diff 0.0) — the new info is wholly in intermediate hops.
- **Centroid-coverage artefact**: REJECTED. Coverage flag is label-neutral (concordance 0.447);
  22/72 chains drop ≥1 hop, only 1/72 has zero usable hops; signal holds (0.643) on ≥2-hop chains.

## Honest caveats

- Leans on 2–3 topics: adornment (20/20 concordant) + ambush ≈ 50% of all within-topic pairs;
  dropping adornment → 0.580. Effect is broad-ish (8–9 topics ≥ chance) but thin.
- Underpowered: within-topic partial corr p≈0.15; cross-topic permutation p≈0.148. Suggestive,
  not significant.
- **No topology signal**: only 5/248 edges and 20/236 nodes recur across topics — nothing to
  link yet. Do NOT make a graph-topology claim.
- **Linkage-vs-liveness untestable** at this n (11 bad vs 52 good, 3 dual-class topics). Don't pivot.
- Shared intermediate-TYPE cut (domain affinity) REFUTED (LOO AUC 0.319, below chance).

## Recommendation

1. **Materialise the graded paths into the `metaphor_bridges` schema** (currently 0 rows) as a
   within-topic candidate-feature substrate — worth banking. Persist `max_hop_cos` and
   `std_hop_cos` (prefer std / max-minus-mean: length-invariant). Do **not** promote into the
   live forge scorer on this evidence.
2. **Grade for topic BREADTH, not chain count.** The binding constraint is topics with enough
   both-class within-topic pairs to power a cross-topic test. Pruning to ≥5-pair topics already
   *raises* the mean (max_hop 0.601 → 0.701), so denser-per-topic + more topics is high-yield.
3. Future cross-topic models: single- or 2-feature specs (not 16); rebuild degree features
   per-fold from train chains only (current leakage +0.013, harmless but don't bake in).
4. Method housekeeping: concordance features silently drop None on different bases
   (max_hop 89, std_hop 70, endpoint 48) — report pair-n inline or fix to a common base.

## Artefacts

- `data-pipeline/scripts/metaphor_graph_features.py` (+ test) — path/structure feature builder
- `data-pipeline/scripts/learning_curve.py` (+ test) — grouped-CV harness (reused)
- `data-pipeline/scripts/grading_io.py`, `extract_cascade_features.py` — loaders/cascade baseline
- `data-pipeline/output/graph_features.jsonl`, `cascade_features.jsonl`, `learning_curve_result.json`
- Branch: `metaphor-graph/completion-harness` (isolated worktree). Cascade-feature baseline:
  full-model AUC 0.554, cascade_only 0.386 (anti-predictive) — cascade features confirmed dead
  for liveness (already known: see context_free_edges_derivation_refuted).
