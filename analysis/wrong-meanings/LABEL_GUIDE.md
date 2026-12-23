# How to label

Each block in your sheet is one step of a metaphor chain. A chain moves from a topic to a vehicle in a few short steps. You see the whole chain with the step marked in [brackets], the head word of that step, a gloss (what the writer of the chain meant by the step), and a lettered list of dictionary senses of the word. The letters are in random order.

For each block decide two things.

## 1. `fit`: which listed senses match the meaning intended here

- Go by the gloss first, then by the chain around the step.
- List every sense a careful reader would accept as what the head word means here. Often that is one sense. Two near-identical senses can both be right.
- A sense that is only loosely related, or shares a topic but means something else, is not a fit.
- If the gloss describes the figurative use of a word and a listed sense covers that figurative use, that sense fits. The literal sense also fits only when the chain plainly uses the literal image.
- Steps name things, states or acts. Prefer noun senses. Accept a verb or adjective sense only when no listed noun sense says the same thing.
- A sense may be broader than the gloss and still fit, as long as the gloss describes an instance of it. A sense narrower than the gloss, or from a special field the gloss does not mention, does not fit.
- If no listed sense matches, return an empty list. Do not force a choice.

## 2. `modifier`: what the extra word or words do

For a phrase that is one word, write `none`. For a longer phrase pick one:

- `picks`: the extra words tell you which of the listed senses is meant. Without them a reader would take the head word in another listed sense, or could not tell.
- `new`: the phrase names an idea that no listed sense carries. Put the best listed sense's definition in place of the phrase and the point of the step is lost.
- `plain`: the extra words only add detail. The head word means the same with or without them, and its sense still carries the step.

## Output

One JSON object per line, one line per block, same order as the sheet:

    {"id": "a1b2c3d4e5f6", "fit": ["B"], "modifier": "picks"}

Judge every block yourself by reading it. Do not write a script or word-matching rule to decide.
