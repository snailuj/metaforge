# Stage 3: the judge eval in Inspect (2026-12-22)

The liveness judge eval now runs in Inspect (`inspect_ai` 0.3.298). Replayed on saved replies, it gives the old harness's verdict on every row. It made no model calls.

    analysis/judge-score/reproduce.sh

## Result

| Set | Calls | Agree | Disagree | Abstain | Kappa | Rows in kappa |
|---|---|---|---|---|---|---|
| june_old | 565 | 565 | 0 | 0 | 0.2966 | 565 |
| june_cleaned | 565 | 565 | 0 | 1 | 0.3347 | 564 |
| harvest_r1 | 1,947 | 1,947 | 0 | 0 | 0.1176 | 15 |

- The June kappas equal the committed results to within 1e-9. No row is missing or extra, and every June gold label matches `data/june_calls.jsonl`.
- The one abstention has no saved reply, in the old run and here.
- The harvest kappa rests on the 15 pairs that have gold and were not shown as examples. It equals the Stage 1 fallback figure, 0.118, and is too small a sample to say anything about the judge.
- Figures: `data/inspect_port_summary.json`.

## What was ported

| Old harness | In `inspect_port/` |
|---|---|
| leave-one-topic-out loop and prompt builder | `export_samples.py` runs the pinned harness once and writes each call as a sample |
| one prompt per call, one user message | `tasks.py`: tasks `june_old`, `june_cleaned`, `harvest_r1`, solver `generate()` |
| saved-reply cache, key sha256(model, NUL, prompt) | `replay_provider.py`: model `replay/<name>`, a miss raises |
| reply parse and abstention | `scoring.py`: `verdict_of`, ported from the July client and `parse_verdict` |
| Cohen's kappa, abstentions dropped | `scoring.py`: metrics `cohen_kappa` and `gold_accuracy` |
| - | `compare.py`: the row-by-row check |

Two Inspect behaviours needed handling:

- The default epoch reducer is `mean`, which turns "live" and "dead" into 0.0 before the metrics see them. The tasks use `mode`.
- A metric without the `list[SampleScore]` annotation is handed bare scores.

## Running it live (costs money, not run here)

Write the samples, which is free, and keep the environment:

    JUDGE_SCORE_VENV=/tmp/judge-venv JUDGE_SAMPLES_DIR=/tmp/judge-samples analysis/judge-score/reproduce.sh
    /tmp/judge-venv/bin/pip install 'openai>=3.4.0'

Then this one command. **It costs money.** It needs `OPENROUTER_API_KEY`:

    /tmp/judge-venv/bin/inspect eval analysis/judge-score/inspect_port/tasks.py@june_cleaned \
        -T samples=/tmp/judge-samples/june_cleaned.jsonl \
        --model openrouter/anthropic/claude-sonnet-4.6 -M reasoning_enabled=false \
        --max-tokens 512 --no-fail-on-error --log-dir /tmp/judge-live-logs

- It makes 565 calls. At the harvest script's estimate of $0.014 a call, which it calls conservative, that is about $8. `harvest_r1` is 1,947 calls, about $27.
- The command has not been run in any form. The flags were read from `inspect eval --help` and the installed provider's source.
- Inspect also reads `.env` files, so a key in one is used even when the variable is unset.

## Limits

- The port does not rewrite the prompt builder or the persona. It takes each prompt from the pinned harness. The replay shows that Inspect sends it unchanged.
- The abstained call has no saved reply, so the replay cannot check its prompt.
- The saved replies are already-parsed JSON. Fenced or wordy model text is tested by unit tests only.
- The June runs went through the `claude` command line, which adds its own system prompt. That prompt is not in the cache key and Inspect does not send it. A live June figure would not be comparable with 0.2966.
- The July client retried an unreadable reply up to three times. The port abstains at once.
- A live API error leaves that sample unscored under `--no-fail-on-error`.
- `replay/` works through `inspect_ai.eval` in Python, as `compare.py` uses it. The `inspect eval` command line reports the model as not recognised.
- The `.eval` logs go to a temporary directory and are removed with it.

## Calls made

- The export step repeats about fifteen lines of harvest loading from `kappa_replay.harvest`, because `kappa_replay.py` was outside this stage. A difference between them would show as a replay miss.
- Harvest gold uses the July filters on the AUC pin, as the Stage 1 fallback does.
- The sample files hold 13 MB of prompts and are not committed.
- A miss becomes an abstention in the task's solver, and only a miss. Any other error fails the eval.
- `requirements.lock.txt` now pins `inspect_ai` and its dependencies. The versions already pinned did not change.

## Prove-test

`prove_break.py` on the new tests. One break stayed green on the first pass: no assertion read the scored-row count of a set with an abstention. The test gained that assertion and all its breaks then turned red. Line numbers refer to the code at the time of the run.

First pass:

```
test_cache_key_is_the_harness_content_address
  red  analysis/judge-score/inspect_port/replay_provider.py:26  /tmp/prove-port/tmpgiu_y5wd/break-1.patch (no NUL separator)
test_hit_returns_the_latest_saved_reply_as_json
  red  analysis/judge-score/inspect_port/replay_provider.py:36  /tmp/prove-port/tmpe5r6vjfx/break-1.patch (first line wins)
  red  analysis/judge-score/inspect_port/replay_provider.py:55  /tmp/prove-port/tmpe5r6vjfx/break-2.patch (reply not JSON)
test_any_other_prompt_or_model_is_a_miss
  red  analysis/judge-score/inspect_port/replay_provider.py:52  /tmp/prove-port/tmpou99mw1q/break-1.patch (model name ignored)
  red  analysis/judge-score/inspect_port/replay_provider.py:52  /tmp/prove-port/tmpou99mw1q/break-2.patch (prompt stripped)
test_a_system_message_is_refused_rather_than_left_out_of_the_key
  red  analysis/judge-score/inspect_port/replay_provider.py:48  /tmp/prove-port/tmp338mppw4/break-1.patch (last message only)
test_reply_is_read_as_the_harness_read_it
  red  analysis/judge-score/inspect_port/scoring.py:31  /tmp/prove-port/tmp5yy_ysl4/break-1.patch (no prose fallback)
  red  analysis/judge-score/inspect_port/scoring.py:41-42  /tmp/prove-port/tmp5yy_ysl4/break-2.patch (case and space kept)
  red  analysis/judge-score/inspect_port/scoring.py:39  /tmp/prove-port/tmp5yy_ysl4/break-3.patch (list unwrapped)
  red  analysis/judge-score/inspect_port/scoring.py:40  /tmp/prove-port/tmp5yy_ysl4/break-4.patch (substring verdict)
  red  analysis/judge-score/inspect_port/scoring.py:38-39  /tmp/prove-port/tmp5yy_ysl4/break-5.patch (unreadable counts as dead)
test_kappa_on_a_known_table_ignores_abstentions_and_rows_without_gold
  red  analysis/judge-score/inspect_port/scoring.py:49  /tmp/prove-port/tmpe15pbmiw/break-1.patch (abstain counted as dead)
  red  analysis/judge-score/inspect_port/scoring.py:49  /tmp/prove-port/tmpe15pbmiw/break-2.patch (no gold counted as dead)
test_accuracy_on_a_known_table_ignores_abstentions_and_rows_without_gold
  red  analysis/judge-score/inspect_port/scoring.py:71  /tmp/prove-port/tmpelx424uj/break-1.patch (abstentions in the denominator)
  red  analysis/judge-score/inspect_port/scoring.py:71  /tmp/prove-port/tmpelx424uj/break-2.patch (only live hits count)
test_kappa_is_undefined_without_two_classes
  red  analysis/judge-score/inspect_port/scoring.py:59  /tmp/prove-port/tmpr0sgv6v7/break-1.patch (empty kappa is zero)
test_kappa_is_zero_not_undefined_when_each_side_has_its_own_single_class
  red  analysis/judge-score/inspect_port/scoring.py:58  /tmp/prove-port/tmphgabdbhp/break-1.patch (one class each is nan)
test_accuracy_is_undefined_with_nothing_scored
  red  analysis/judge-score/inspect_port/scoring.py:70  /tmp/prove-port/tmpio91xucz/break-1.patch (empty accuracy is zero)
test_task_scores_every_sample_against_its_gold
  red  analysis/judge-score/inspect_port/tasks.py:52-53  /tmp/prove-port/tmpbxdq7c74/break-1.patch (default mean reducer)
  red  analysis/judge-score/inspect_port/tasks.py:44  /tmp/prove-port/tmpbxdq7c74/break-2.patch (miss not flagged)
  red  analysis/judge-score/inspect_port/tasks.py:32  /tmp/prove-port/tmpbxdq7c74/break-3.patch (metadata dropped)
  red  analysis/judge-score/inspect_port/tasks.py:32  /tmp/prove-port/tmpbxdq7c74/break-4.patch (target dropped)
  red  analysis/judge-score/inspect_port/scoring.py:79  /tmp/prove-port/tmpbxdq7c74/break-5.patch (gold is the verdict)
  red  analysis/judge-score/inspect_port/replay_provider.py:26  /tmp/prove-port/tmpbxdq7c74/break-6.patch (prompt stripped in the key)
  red  analysis/judge-score/inspect_port/scoring.py:56  /tmp/prove-port/tmpbxdq7c74/break-7.patch (metric loses its annotation)
test_an_error_other_than_a_miss_is_not_an_abstention
  red  analysis/judge-score/inspect_port/tasks.py:42  /tmp/prove-port/tmpqot_rg7p/break-1.patch (every error abstains)
test_june_samples_are_the_harness_calls_in_order
  red  analysis/judge-score/inspect_port/export_samples.py:49  /tmp/prove-port/tmp1br9gqrq/break-1.patch (repeat never advances)
  red  analysis/judge-score/inspect_port/export_samples.py:45  /tmp/prove-port/tmp1br9gqrq/break-2.patch (frozen ignored)
  red  analysis/judge-score/inspect_port/export_samples.py:23  /tmp/prove-port/tmp1br9gqrq/break-3.patch (labels swapped)
  red  analysis/judge-score/inspect_port/export_samples.py:29  /tmp/prove-port/tmp1br9gqrq/break-4.patch (topic left as given)
  red  analysis/judge-score/inspect_port/export_samples.py:29  /tmp/prove-port/tmp1br9gqrq/break-5.patch (run dropped)
  red  analysis/judge-score/kappa_replay.py:25  /tmp/prove-port/tmp1br9gqrq/break-6.patch (harness repeats changed)
test_harvest_samples_cover_saved_edges_with_gold_only_for_unshown_pairs
  red  analysis/judge-score/inspect_port/export_samples.py:69  /tmp/prove-port/tmptfrrtr15/break-1.patch (shown pair keeps gold)
  red  analysis/judge-score/inspect_port/export_samples.py:67-68  /tmp/prove-port/tmptfrrtr15/break-2.patch (unsaved chains kept)
  red  analysis/judge-score/inspect_port/export_samples.py:73  /tmp/prove-port/tmptfrrtr15/break-3.patch (frozen ignored)
  red  analysis/judge-score/inspect_port/export_samples.py:71  /tmp/prove-port/tmptfrrtr15/break-4.patch (examples left out of prompt)
  red  analysis/judge-score/inspect_port/export_samples.py:71  /tmp/prove-port/tmptfrrtr15/break-5.patch (ungraded counts as dead)
  red  analysis/judge-score/inspect_port/export_samples.py:73  /tmp/prove-port/tmptfrrtr15/break-6.patch (few_shot flag dropped)
test_a_saved_edge_with_no_chain_is_an_error
  red  analysis/judge-score/inspect_port/export_samples.py:61  /tmp/prove-port/tmp3j49is9p/break-1.patch (lost edges ignored)
test_written_samples_refuse_a_repeated_id
  red  analysis/judge-score/inspect_port/export_samples.py:78  /tmp/prove-port/tmpi6dso0sf/break-1.patch (no id check)
  red  analysis/judge-score/kappa_replay.py:95  /tmp/prove-port/tmpi6dso0sf/break-2.patch (rows run together)
test_matching_sets_pass_with_hand_computed_figures
  red  analysis/judge-score/inspect_port/compare.py:31  /tmp/prove-port/tmpx0sjb933/break-1.patch (abstain counted as dead)
  green  analysis/judge-score/inspect_port/compare.py:74-75  /tmp/prove-port/tmpx0sjb933/break-2.patch (abstentions in gold_rows)
  red  analysis/judge-score/inspect_port/compare.py:30  /tmp/prove-port/tmpx0sjb933/break-3.patch (harvest model wrong)
  red  analysis/judge-score/inspect_port/compare.py:50  /tmp/prove-port/tmpx0sjb933/break-4.patch (june runs pooled)
  red  analysis/judge-score/inspect_port/compare.py:96  /tmp/prove-port/tmpx0sjb933/break-5.patch (accuracy is kappa)
test_one_differing_row_fails_the_run
  red  analysis/judge-score/inspect_port/compare.py:67-68  /tmp/prove-port/tmp1nwyolgw/break-1.patch (every shared row agrees)
  red  analysis/judge-score/inspect_port/compare.py:69  /tmp/prove-port/tmp1nwyolgw/break-2.patch (missing not counted)
  red  analysis/judge-score/inspect_port/compare.py:70  /tmp/prove-port/tmp1nwyolgw/break-3.patch (extra not counted)
  red  analysis/judge-score/inspect_port/compare.py:97  /tmp/prove-port/tmp1nwyolgw/break-4.patch (gold mismatch not fatal)
  red  analysis/judge-score/inspect_port/compare.py:131  /tmp/prove-port/tmp1nwyolgw/break-5.patch (exit code ignores sets)
test_a_june_kappa_that_differs_from_the_saved_result_fails
  red  analysis/judge-score/inspect_port/compare.py:98  /tmp/prove-port/tmppwdcuirg/break-1.patch (saved kappa unread)
test_a_prompt_that_no_longer_matches_is_a_disagreement
  red  analysis/judge-score/inspect_port/compare.py:64  /tmp/prove-port/tmp9ny4efzq/break-1.patch (abstain agrees with anything)
  red  analysis/judge-score/inspect_port/tasks.py:44  /tmp/prove-port/tmp9ny4efzq/break-2.patch (miss not flagged)
```

After the test was fixed:

```
test_matching_sets_pass_with_hand_computed_figures
  red  analysis/judge-score/inspect_port/compare.py:31  /tmp/prove-port/tmpe8hj5mye/break-1.patch (abstain counted as dead)
  red  analysis/judge-score/inspect_port/compare.py:74-75  /tmp/prove-port/tmpe8hj5mye/break-2.patch (abstentions in gold_rows)
  red  analysis/judge-score/inspect_port/compare.py:30  /tmp/prove-port/tmpe8hj5mye/break-3.patch (harvest model wrong)
  red  analysis/judge-score/inspect_port/compare.py:50  /tmp/prove-port/tmpe8hj5mye/break-4.patch (june runs pooled)
  red  analysis/judge-score/inspect_port/compare.py:96  /tmp/prove-port/tmpe8hj5mye/break-5.patch (accuracy is kappa)
```
