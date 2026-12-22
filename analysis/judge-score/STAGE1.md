# Stage 1: reproduce the judge figures (2026-12-22)

## The command

From a clone of the repository:

    analysis/judge-score/reproduce.sh

It needs Python 3.12 or newer, git access to the remote and a package index. It makes no model calls and reads no API key. Kappa replays block sockets.

## What reproduces

| Figure | Reported | Rebuilt | Status |
|---|---|---|---|
| 19 Dec AUC, judge-trained model against gold | 0.686, band [0.61, 0.76] | 0.686, band [0.612, 0.761] | reproduced |
| July kappa, pre-cutover | 0.524 | none | not reproducible: 0 hits, 190 misses |
| July kappa, post-cutover | 0.501 | none | not reproducible: 0 hits, 190 misses |
| July kappa, post-regrade | 0.515 | none | not reproducible: 0 hits, 190 misses |

The AUC is on 190 gold pairs and 95 topics, from 1,426 training rows with the gold topics removed. 35 of the 190 pairs take their features from the harvest.

## Why the July kappa does not come back

A kappa replay needs the model's reply to each prompt. The July runs' reply file was never committed. Only two reply files were found on the remote branches and in history:

| File | Replies | What it serves |
|---|---|---|
| `data-pipeline/output/liveness_resnap/judge_cache.jsonl` | 1,104 | the June runs |
| `data-pipeline/output/edge_harvest/harvest_r1_cache.jsonl` | 1,947 | the July harvest |

Both were tried for each July variant, under both model names (`anthropic/claude-sonnet-4.6` and `sonnet`): 0 of 190 hit every time.

The replay itself works. Two controls show it:

- The June runs replay to the committed values exactly: 0.2966 (565 hits, 0 misses) and 0.3347 (564 hits, 1 miss, which is the 1 abstention in the committed result).
- All 1,947 harvest prompts rebuild to a saved key and give the committed verdict. So the July persona, prompt layout and model name are right.

The July reply file is probably on the machine that ran it, at `.worktrees/judge-harness/data-pipeline/output/judge_cache.jsonl`, the harness default (inferred, not checked). If it turns up:

    JUDGE_CACHE_EXTRA=/path/to/judge_cache.jsonl analysis/judge-score/reproduce.sh

Running the judge again would cost money and give a new figure, not the July one.

## What the July figures were measured on

The replay rebuilds which pairs the harness scores, with no model replies needed.

| Variant | Gold rows | Topics | Calls | Distinct pairs scored | Gold dead / live calls |
|---|---|---|---|---|---|
| pre-cutover | 84 | 47 | 190 | 38 | 110 / 80 |
| post-cutover | 84 | 47 | 190 | 38 | 110 / 80 |
| post-regrade | 98 | 61 | 190 | 38 | 110 / 80 |

- Topic counts and gold row totals match the report's table.
- The 190 in each confusion matrix is 38 pairs judged 5 times. The harness skips a topic whose pairs are all live or all dead.
- This settles "61 topics but a matrix of 190": the 14 rows added by the re-grade sit in skipped topics.
- The 38 scored pairs and their gold labels are the same in all three variants.
- The text of each scored pair (words and glosses) is also the same in all three. Only the example block differs.
- Pre-cutover and post-cutover share 152 of 190 prompts. Post-cutover and post-regrade share none.
- The reported bands come from 5 repeats over the same 38 pairs. They do not show the uncertainty from having only 38 pairs.

So the report's comparison of 0.524, 0.501 and 0.515 does not test sense correction or re-graded verdicts on any scored pair. Both reach the run only through the examples.

## Fallback figure (not the July kappa)

Kappa between the committed harvest verdicts and gold, on chains both cover. It differs from the July figure: other pairs, one fixed example block, one call per pair.

| Gold filter | Kappa | Pairs | Topics | Confusion (rows gold, columns judge; dead, live) |
|---|---|---|---|---|
| July filters | 0.118 | 15 | 4 | [[7, 2], [4, 2]] |
| no 11 June floor | 0.265 | 35 | 8 | [[14, 3], [10, 8]] |

Both samples are too small to support or contradict 0.52. One pair that was in the harvest's example block is left out.

## Pins

| Name | Branch | SHA |
|---|---|---|
| June harness | `metaphor-graph/judge-harness` | `8f350c210f3789c01c2f651abf3b87fcbb432145` |
| July harness | `metaphor-graph/judge-harness` | `b353bce4419e907599e1c60a2b1296878758f333` |
| saved replies and harvest | `metaphor-graph/judge-harness` | `6b9992b26ae2289d32ae650602e61b377661089d` |
| cascade features | `metaphor-graph/completion-harness` | `16c29be88c48a64933d0986cd622617d4acbdf75` |
| corrected-sense chains | `metaphor-graph/phrase-as-node` | `7669ae56595e6f00126737ceb6234d0e2d085d02` |
| gold, pre-cutover | `grading-data` | `b180c4c5262cf0cfbad287060d3290d8f1d8ff88` |
| gold, post-cutover | `grading-data` | `2771e30051cfecf074d7b5c651f229ec5e1af471` |
| gold, post-regrade | `grading-data` | `cd50ec003341b2a6f622b26a9b23d7435a095a7c` |
| gold for the AUC and fallback | `grading-data` | `76fe3eb36434752ecb2afdcc6ccd3028738666e7` |

## Limits

- `data/2026-12-19-gold_features.jsonl` is taken as saved. How it was built from the database is not rebuilt here.
- The AUC's gold drops `bad_sense` rows only. It does not apply the July harness's 11 June floor or sense quarantine.
- The July gold snapshots are chosen by commit time. The shape table gives the same scored pairs for any snapshot in the window.
