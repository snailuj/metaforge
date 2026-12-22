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

## What the grading tool showed, and what the page shows

The grade panel (`git show c0c1803^:web/src/components/mf-grade-panel.ts`, render at lines 486 to 559; deleted in `c0c1803`, 2026-12-11) showed, per chain:

| Grading tool | Marking page |
|---|---|
| The path, each step's phrase, with its head word in small italics where the two differ (line 506) | Same: first and last words large, middle steps down a rule, head word muted beside its phrase |
| Tap or hover a step: the WordNet meaning and kind of its word from `chain_glosses_provisional.jsonl`, or "no gloss for this sense" (lines 361 to 379) | Tap a step: its meaning, or "No meaning saved for this step" |
| Topic and vehicle rows: word, kind (noun, verb, adj, adv), meaning (lines 231 to 251) | Shown under each large word, kinds spelled out |
| A sense list per step, for ticking other apt senses (lines 300 to 355) | Left out: a sense tick, not a live/dead call |
| "last saved" prior verdict, and a ring on the button of the prior verdict (lines 488 to 498, 512 to 517) | Left out: the owner's own earlier label |
| Live, Dead, Irrelevant; linkage, tiers, confidence, tags, notes | Live and Dead only, as asked |
| The walk's triage score and structural flags | Never sent to the panel (`grading.ts` lines 142 to 146); not on the page either |

The grading tool had no on-screen definition of live and dead, so nothing could be copied verbatim. The page's line is new wording, close to the owner's rubric in `liveness_judge_persona.md` (lines 41 to 50): "Live: the pair makes you see the first word in a fresh way. Dead: the pair is worn out, says nearly the same thing twice, or your eye slides past it."

The page embeds only `pair_id`, the two words with kind and meaning, and the path with meanings, in a fixed shuffle (`stage5/build_page.py`, `default_rng(20261228)`). `stage5/test_build_page.py` checks that nothing else is embedded: no signature, word id, source file, family, label or model output.

### Saving

Marks go to `db.doc("marks/" + pair_id).set({pair_id, mark, at})` and to this browser's `localStorage`. Editing waits for the first full read of `marks`, so a revisit opens at the first unmarked pair. If the store is missing, errors, or gives no full read within 10 s, the page says saving is off and keeps marks in the browser; Download my marks saves `stage5-marks.json` (a list of `{pair_id, mark, at}`) at any time. When publishing, a suggested declaration that lets only the owner read or write marks: `{db: {rules: [{path: "marks", read: "owner", write: "owner"}]}}`.

### Floor (ux-floor)

`stage5/test_marking_page.cjs` checks, light and dark: axe finds no violation and the junk-text check finds nothing in loading, unmarked, step open, marked with a failed save, saving off and done; every visible button is at least 44 by 44 px at 390, 720 (1440 at 200% zoom) and 1440 px wide, with no sideways scroll; Tab shows a 3 px ring. Colours are tokens with a dark set; text contrast is at least 6.5:1, control borders at least 3.2:1. The one motion (progress bar width) sits inside `prefers-reduced-motion: no-preference`. Layout uses logical properties. Live and Dead are a pair of equal controls on purpose: a dominant one would push the mark. N/A: form inputs (none), destructive actions (none; a mark changes, never clears), images (none), navigation (one page).

Screenshots: `/mnt/project-files/screenshots/stage5/` (`pair-`, `marked-` at 390 and 1440, light and dark; `saving-off-` and `done-` at both widths).

## Marking page: states and transitions (`stage5/marking.html`)

Two regions, each its own table.

### Saving

| State | Shown as |
|---|---|
| Loading | "Loading your saved marks" (status); Live and Dead disabled |
| On | "Saving is on" then "Saved" after each write (status) |
| Failed | "Your last mark did not save online. It is kept in this browser." with Try saving again (alert) |
| Off | "Saving is off on this page. Your marks stay in this browser. Download them when you finish." (alert) |

| State | store found | no store | first full read | listener error | 10 s pass | write fails | write succeeds | Try saving again |
|---|---|---|---|---|---|---|---|---|
| Loading | subscribe, stay | Off | merge, write local-newer marks, On, open first unmarked pair | Off | Off, keep listening | no-op: no writes before a read | no-op | not shown |
| On | no-op (resolves once) | no-op | merge newer marks from elsewhere, no write | Off | no-op: timer cleared | Failed | On, "Saved" | not shown |
| Failed | no-op | no-op | merge as On | Off | no-op | stay Failed | On when nothing is left failed | retry each failed mark, button disabled while in flight |
| Off | no-op | no-op | merge, write local-newer marks, On; stay on the same pair | stay Off | no-op | no-op: no store | no-op | not shown |

Merge rule: per pair, the record with the later `at` wins. A write goes out only when the mark changed, one write at a time per document; a second change while one is in flight waits and sends only the latest value.

### Pair

| State | Shown as |
|---|---|
| Locked | the pair is shown, Live and Dead disabled |
| Unmarked | "Not marked yet"; Next hidden |
| Marked live / dead | that button filled with a tick and `aria-pressed`, "Your mark: live"; Next shown |
| Done | "All 60 pairs are marked", Download my marks, Look over my marks |

| State | Live or Dead (button, L, D) | Back (button, left arrow) | Next (button, right arrow) | mark from another device | Download my marks |
|---|---|---|---|---|---|
| Locked | no-op | no-op (disabled) | no-op | shown when it arrives | downloads this browser's marks |
| Unmarked | sets the mark, saves, moves on | previous pair; disabled on the first | no-op (hidden) | shows it | downloads |
| Marked, same answer | no write, moves on | previous pair | moves on | newer one shows | downloads |
| Marked, other answer | changes the mark, saves, moves on | previous pair | moves on | newer one shows | downloads |
| Done | no-op | pair 60 | no-op | counts update | downloads |

"Moves on" means the next pair; after pair 60, the first unmarked pair, or Done when none is left.

Repeated gestures: the same answer twice is idempotent (no second write). Back and Next step one pair per press. Download twice downloads the same file twice. Try saving again ignores presses while its retry is in flight.

Inverse of a mark: Back, then the other answer. There is no clear: every pair must end with a mark. Keys with Ctrl, Alt or Meta held are ignored, so browser shortcuts still work.

## Scoring the marks, once (`stage5/score_marks.py`)

    python analysis/judge-score/stage5/score_marks.py stage5-marks.json

It takes the page's download or a dump of the `marks` collection. It refuses, writing nothing, unless each of the 60 pairs has one mark (live or dead; the latest `at` wins for a repeated pair) and no unknown pair appears. It then reports the live rate with a Wilson 95% interval and, for each model in `data/stage5_model_scores.jsonl` (Path-Geometry only), the AUC with a 95% interval from 2,000 resamples of pairs (`default_rng(0)`, percentile, one-class draws skipped and counted). One pair per topic, so a pair resample is a topic resample. It writes `data/stage5_result.json` with the sha256 of each input, and refuses to run while that file exists.

## Tests and proofs

| Test file | Rule it guards |
|---|---|
| `stage5/test_select_pairs.py` | no labelled signature, labelled word-id pair or example pair is picked; one pair per topic id and word; quotas by largest remainder; the committed pick equals a fresh run |
| `stage5/test_model_scores.py` | no Stage 5 topic trains the model; saved scores equal a fresh fit |
| `stage5/test_build_page.py` | the page embeds only the words, kinds, meanings and path, in the seeded order; no id, label or model output |
| `stage5/test_marking_page.cjs` | the state tables above, plus the floor checks |
| `stage5/test_score_marks.py` | one run only; complete marks only; Wilson and AUC equal hand values |

Each break below was run with the prove-test script and turned its test red: dropping the topic-word check in `pick`, the labelled-pair check in `eligible`, the word filter in `training_rows`; adding `source` to the page payload; removing the result-exists refusal and the missing-mark check in `score_marks.py`; letting a second write start while one is in flight; unlocking on a cached snapshot; and writing an unchanged mark. The last one first stayed green, because a later change in the same test coalesced the repeat away; the test now repeats a saved answer after its write lands.

Run: `cd analysis/judge-score/stage5 && python -m pytest -q` (numpy, scikit-learn, pytest as in `../requirements.lock.txt`) and `node test_marking_page.cjs` (Playwright; `AXE_PATH` pointing at `axe-core/axe.min.js`).
