# Results

Chooser prompt frozen in `a023be5`. Held-out topics scored on 22 Dec 2026. Files: `data/score_held_out.json`, `data/score_owner.json`, `data/score_owner_labels.json`, `data/score_work.json`.

## Held-out topics

120 topics whose chains nobody had graded, one random chain each, 376 picks. Judged by the blind labels.

| | Before | After | 95% interval, after |
|---|---|---|---|
| Wrong picks | 42.6% (160) | 7.2% (27) | 4.7% to 9.9% |
| Chains with a wrong pick | 78.3% (94) | 20.8% (25) | 14.2% to 28.3% |
| Right picks that stay right | | 97.7% (211 of 216) | 95.5% to 99.5% |

Wrong picks fell by 35.4 points (interval 29.9 to 40.9). The chooser fixed 138 picks and broke 5. Of the 160 wrong picks, 17 were steps the snapper left with no sense although one fits. After the change it is 4 of 27.

The gain is largest on phrases in the middle of a chain: 118 of 196 wrong before, 19 after.

## Why the picks were wrong

Of the 160 wrong picks, 137 had a listed sense that fits and 23 had none. On phrases it was 105 of 118. The work and July chains, which decided the fix, gave 127 of 146.

| Agreement of the two first labellers (kappa) | Held-out | Work and July |
|---|---|---|
| Is today's pick right? | 0.91 | 0.90 |
| Does any listed sense fit a wrong pick? | 0.89 | 0.68 |
| What does the modifier do in a wrong phrase? | 0.31 | 0.37 |

The last question has no reliable count: one labeller called 68 of the 118 wrong phrases a new idea, the other 23. What holds up is that the right sense was usually on the list and was not chosen.

## Checks against the owner

The owner had named the right sense of 56 vehicle words by hand, and 51 are still in the chain files. All are single words at the end of a chain. This is the only human evidence here.

| | Judged by the owner's named sense | Judged by blind labels on the same 51 |
|---|---|---|
| Today's snapper right | 40 | 37 and 37 |
| Chooser right | 42 | 46 and 47 |

- Against the owner the chooser fixed 7 and broke 5, which is no clear gain.
- The labels favour the chooser. Both labellers accept the owner's sense on 44 of the 51. On the other 7 the owner mostly took the nearest listed sense, and the labels mostly say none fits, as the chooser often does.
- So the true held-out rate is likely above 7.2%. On this kind of word the owner's reading puts the chooser at 9 of 51 wrong (18%), where the held-out labels give 5 of 120 (4%).
- The 40 is not a fresh baseline either. The owner had marked 34 of the 51 wrong, and 26 of those now carry the sense the owner named, from later work on the snapper. On the 8 still wrong the chooser gets 6. On the 26 already corrected it breaks 3.

July chains: the owner tagged a wrong sense on 8 of 24. The labels mark all 8 and also 12 of the 16 the owner did not tag. After the chooser they mark 4, one of them among the 8. These chains helped choose the prompt and the labels are not the owner's, so this is not an independent check. It does show that the labels read more strictly than the owner did, so the July 33% and its 10% target cannot be compared with the 78% here.

## Limits

- The labellers and the chooser are Claude models, though different ones, and the check above shows a shared lean.
- The prompts were answered by an agent on the small model reading a file, not by the command-line call in `sense_chooser.py`. The prompt text is the same, byte for byte.
- The held-out and owner figures above come from the sampled chains only. The whole stock was run later, see "Full run" below.
- The chooser fixes which sense a step gets. It does not give "tangled passage" more meaning than "passage", so the lost-modifier tag from July (5 of 24) is untouched.
- A word with its own entry is not also looked up in its singular: "weeds" offers only the mourning garment.
- The commit that added the scorer also added the raw held-out replies, so git does not prove that the scorer came first. The scorer has not changed since.

## Full run

2 Jan 2027: all 3,125 chains (320 topics, 9,862 steps after the topic), 125 prompts of 25 chains, answered by Haiku agents that took three prompts each. Every prompt got a usable answer for every step in the first round.

| | Count |
|---|---|
| Picks changed | 4,423 (44.8%) |
| One sense to another | 3,862 |
| No sense to a sense | 332 |
| A sense to no sense | 229 |
| Picks kept | 5,439 (55.2%) |
| Steps with no sense after the run | 283, was 386. 236 the model answered "none fits", 47 have no entry to choose from |
| Chains with at least one change | 2,646 of 3,125 |
| Vehicles changed | 671 of 3,125 |

Every output record passes the chain.v2 model, and nothing differs from the source apart from the picks and the fields built from them.

The labelled chains were answered again as part of this run, in different batches:

| Wrong picks | Today | December | Full run |
|---|---|---|---|
| Held-out, 376 picks | 42.6% | 7.2% | 8.0% (5.3% to 10.8%) |
| Work and July, 332 picks | 44.0% | 8.4% | 8.1% (5.4% to 11.1%) |

Right picks kept on held-out topics: 211 of 216, as before. The held-out labels had been scored once already, so this is a repeat and not a second independent test. The chooser gave December's answer on 634 of 704 steps (90%), so about one pick in ten depends on the run. The place of a prompt in an agent's three made no visible difference (92%, 88% and 90% agreement).

31 of the owner's 51 named words are in this stock: 23 right before, 25 after. That is still no clear gain by the owner's reading.

Side effects: 85 chains now use one sense twice, up from 73. On three vehicles the model chose the topic's own sense, so the old pick stayed. Two of those already shared the topic's sense in the source.

Files: `data/chain-topics_stock_rechosen.jsonl.gz` (the re-chosen stock), `data/replies/full/` (raw replies), `data/picks_full.jsonl`, `data/score_full_held_out.json`, `data/score_full_work.json`. The source, `data-pipeline/grading/stock/chain-topics_stock.jsonl`, is unchanged and nothing reads the new file. To rebuild it, copy the replies to an empty folder and run `full_run.py STOCK DB FOLDER OUT`.
