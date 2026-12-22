# Wrong-meaning picks: how this run measures them

Written before any label or held-out pick was read. Changes after that point are listed at the end with a date.

## What is scored

A metaphor chain is a list of steps from topic to vehicle. Each step holds a phrase, its head word, a one-line gloss the generator wrote, and the WordNet sense the snapper picked. The first step is the topic, which was vetted separately, so it is left out. Every other step is one pick.

- Main figure: share of topics whose sampled chain holds at least one wrong pick. This is the July figure (8 of 24, 33%).
- Second figure: share of single picks that are wrong.

Source: `data-pipeline/output/pan_migration/chain-topics_stock_v2.jsonl` on `metaphor-graph/phrase-as-node`, 3,125 chains over 320 topics. The July figure came from the same file.

## Split

The owner has graded 94 of the 320 topics. Those can only be work topics. The other 226 are ordered by a salted hash of the topic's synset id. The first 120 are held-out and the rest are work. One chain per topic is drawn by the same kind of hash, unfiltered, as in July.

Labelled sets:

- held-out: 120 chains, one per topic
- work: 80 chains from the ungraded work topics
- July: the owner's own 24 chains, a check on the labels against a person

## Labels

A labeller sees the chain, the phrase, the head word, the gloss and every sense of the word in a shuffled order. It does not see which sense the snapper picked, or that a snapper exists. It returns the set of senses that fit (possibly none) and, for phrases of more than one word, what the modifier does:

- `picks`: the modifier points to one of the listed senses, and the bare word would leave the reader with another sense or unsure
- `new`: no listed sense of the head word carries the point of the phrase
- `plain`: the modifier adds detail, and the head word means the same without it

Two labellers on different models label every item, neither seeing the other's answers. Where their accepted sets differ, a third labels the item blind, and a sense counts as right when two of the three accept it. Kappa is reported on the two first labellers, before the third.

## Scoring

- A picked sense is right when it is in the accepted set.
- Leaving a step without a sense (a phrase node) is right only when the accepted set is empty.
- Intervals are 95% percentile bootstraps over topics, 10,000 resamples. Before and after are compared on the same resampled topics.
- Kept-right rate: of the picks right today, the share still right after the change.

## Choosing the fix

Every candidate is tuned and compared on work and July chains only. One is chosen and frozen in a commit. The held-out set is then scored once.

Any fix that uses a Claude model is run on a different model from the first two labellers, since a shared model could agree with itself.
A second check uses the owner's own corrections in `sense_labels_provisional.jsonl` (43 wrong picks with the right sense named, 24 confirmed right). It is never tuned on.

## Frozen choice

22 Dec 2026, before any held-out result was read. The held-out labels were made in the same blind pass as the work labels; only the import count and the number of disputed items had been looked at.

On work and July chains (332 picks) a listed sense fitted in 127 of the 146 wrong picks. The fault is mostly in choosing from the list, so the fix is a chooser and not a new kind of node.

| Candidate | Wrong picks | Chains with one | Right picks kept |
|---|---|---|---|
| Today's snapper | 44.0% | 86.5% | 100% |
| Most common noun sense | 40.7% | 79.8% | 71.0% |
| Word-overlap rules, best of 48 settings | 25.6% | 63.5% | 88.7% |
| Small model (Haiku), first prompt | 8.7% | 27.9% | 95.7% |
| Small model (Haiku), second prompt | 8.4% | 26.0% | 97.3% |

Chosen: `data-pipeline/scripts/sense_chooser.py` with the second prompt. No further changes before the held-out score.

Third check added at the same time: 51 vehicle words whose right sense the owner named by hand. They were not used for any choice above.

## Changes after the held-out score

None of these changes a pick or a held-out figure.

- `rules.py` now holds the two no-model baselines, which were first run from a scratch file. It gives the same figures.
- The blind labellers also labelled the owner's 51 words (`owner_labels.py`), to test the labels and not the chooser. This was added after the owner check and the held-out labels disagreed on single words.
- The owner check covers 51 words and not the 67 planned above. The chooser never touches a topic, and 5 chains are no longer in any file.
- `sense_chooser.py` had its cache, logging and word lookup tightened after review. The prompts it builds for the held-out chains are byte for byte the same.
