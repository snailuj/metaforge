# Results

Scored once, 22 Dec 2026, with the chooser frozen in `a023be5` and the scorer in `2289cfd`. Files: `data/score_held_out.json`, `data/score_owner.json`, `data/score_work.json`.

## Held-out topics

120 topics nobody had graded, one random chain each, 376 picks.

| | Before | After | 95% interval, after |
|---|---|---|---|
| Wrong picks | 42.6% (160) | 7.2% (27) | 4.7% to 9.9% |
| Chains with a wrong pick | 78.3% | 20.8% | 14.2% to 28.3% |
| Right picks that stay right | | 97.7% (211 of 216) | 95.5% to 99.5% |

Wrong picks fell by 35.4 points (interval 29.9 to 40.9). The chooser fixed 138 picks and broke 5.

## Why the picks were wrong

Of the 160 wrong picks, 137 (86%) had a listed sense that fits, and 23 had none. On phrases it was 105 of 118. The work topics gave the same split: 127 of 146.

The two labellers agree well on whether today's pick is right (kappa 0.91) and whether any listed sense fits a wrong pick (kappa 0.89). They do not agree on what the modifier does (kappa 0.31): one called 68 of the 118 wrong phrases a new idea, the other 23. So the finer question has no reliable count. What is reliable is that the right sense was on the list about nine times in ten.

## Checks against the owner

- July chains, 24 topics: the owner tagged a wrong sense on 8. This audit marks at least one wrong pick on 20 of the same 24, because it checks every step. After the chooser it marks 4. The July 33% and its 10% target are on the owner's lighter reading, so they cannot be compared with the 78% here.
- Named senses: the owner had named the right sense of 51 vehicle words by hand. Today's snapper matches 40 and the chooser 42, with 7 fixed and 5 broken. That is no clear gain. All 51 are single words at the end of a chain, where today's snapper already does best. The large gain is on phrases in the middle: 118 of 196 wrong before, 19 after.

## Limits

- The labels come from Claude models, and so does the chooser (a different model). They may share blind spots. The owner's own named senses show a much smaller gain.
- The prompts were answered by an agent on the small model reading a file, not by the command-line call in `sense_chooser.py`. The prompt text is the same.
- Only the sampled chains were run. The full stock is 3,125 chains, about 125 calls and 1.5 million tokens of prompt.
- The chooser fixes which sense a step gets. It does not give "tangled passage" more meaning than "passage", so the lost-modifier tag from July (5 of 24) is untouched.
- A word with its own entry is not also looked up in its singular: "weeds" offers only the mourning garment.
