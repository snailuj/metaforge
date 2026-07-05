# Can Fable 5 grade? — blind agreement experiment + the sense-noise finding

**Date:** 2026-07-03
**Branch:** `metaphor-graph/judge-harness`
**Context:** Operator asked whether the Fable 5 main-loop model could grade
metaphors well enough to bootstrap gold tonight. Gold can't be minted by a
model (κ is fit-to-Julian; the judged corpus IS his taste), so instead we ran
Fable as a *blind judge* against Julian's existing final-form gold and measured
κ(Fable, Julian) directly, then Julian adjudicated every disagreement.

## Method

- Blind set: 41 liveness pairings from the post-floor final-form gold
  (`--gold-since 2026-06-11`, sense-suspects excluded), with the 6 render-exposed
  verdicts held out. Fable saw only `topic (gloss) -> vehicle (gloss)` — no chain,
  tags, notes, or gold label.
- Fable graded live/dead with a one-line reason each.
- Scored against Julian's gold; Julian then adjudicated all 19 disagreements
  inline (confirm / flip / "wrong sense").

## Result — three lenses

| lens | n | agreement | κ |
|---|---|---|---|
| A. Raw blind (naive) | 41 | 0.537 | **0.167** |
| B. Sense-cleaned only (quarantines removed, no taste flips — UNANCHORED) | 34 | 0.647 | **0.311** |
| C. + taste adjudications (partly circular — Fable argued Julian toward its verdicts) | 34 | 0.824 | **0.598** |

**Headline = B.** Fable zero-shot, after removing gold rows whose recorded
sense ≠ the sense Julian graded, agrees at **κ 0.311 — statistically level with
the tuned Sonnet judge's 0.332** (measured against the same gold). No few-shot,
no persona, no calibration. C (0.598) is the ceiling if Fable also learns the
residual boundary cases, but Fable helped move that target, so it is NOT the
result — it's an optimistic bound.

⚠️ n=34 is small; all three κ have wide bands. Directional, not validated.

## The finding that matters: the gold is sense-contaminated, and it caps EVERY judge

**44% of the disagreements (7 of ~16 non-duplicate) were gold sense-mismatches,
not taste.** Julian repeatedly graded a more vivid/different sense than the
pipeline recorded:

| pairing | Julian graded | recorded synset | verdict at recorded sense |
|---|---|---|---|
| optics → eye | seeing organ | "central area within a region" (eye of storm) | dead |
| outset → overture | musical prelude | "tentative diplomatic suggestion" | dead |
| outset → threshold | physical doorway | "abstract starting point" | dead (restatement) |
| foreboding → smoke | concrete smoke rising | "indication of hidden activity" (figurative) | dead (synonym) |
| nostalgia → ruin | verb *to ruin* | noun "a ruined building" | dead |
| publicity → aperture | camera iris (exposure control) | "man-made opening, usually small" | dead |
| anchor → tendon | (misread) | verb "fix firmly and stably" | dead |

All 7 quarantined to `gold_sense_suspect.jsonl` (10 rows total with the 3 from
the earlier enactment pass), status `pending_regrade`.

**Implication:** Sonnet's κ 0.332 was ALSO measured against this ~1-in-6
sense-noisy gold. Cleaning the gold (re-grade at correct sense) should lift the
measured κ of *every* candidate judge. **The binding lever on the judge is not
model choice — it is the snapper/sense-fidelity of the vehicle (Track B
phrase-as-node).** This converges with the whole programme thesis yet again.

## Fable's residual genuine-taste errors (named, symmetric, few-shot-able)

- **Too generous on apt-but-familiar.** `anxiety → quicksand` (both chains):
  Fable graded live on mechanistic aptness (struggling makes you sink = the
  phenomenology). Julian holds dead: worry-as-quicksand is *overused*, and
  **familiar = dead even when the mechanism is apt.** Fable under-weighted
  overuse vs mechanism.
- **Too strict on "affective shadow" pairings.** Julian holds live where the
  vehicle imports a connotation the topic lacks:
  - `euphoria → vertigo`, `euphoria → combustion` — the vehicle carries a
    darker/self-consuming edge that recolours the bright topic; that dark shadow
    IS the leap, even when the surface mapping looks near-synonymous.
  - `anxiety → pendulum` — the mapping is *recurrence / inevitable return*, not
    oscillation-per-se; anxiety recurs.
  - `nostalgia → photograph` — metonymy that still reads live to Julian
    (Fable objected it's the literal artefact).

  Lesson: grade the connotative shadow the vehicle casts back on the topic, not
  just its denotation.

## Topic-selection side-finding

`optics` (a branch of physics) is near-un-metaphorable — all three optics→X
pairings were troubled. Abstract academic-domain topics lack experiential
handholds AND are off-target (Metaforge targets emotional/experiential concepts
for genre writers). **The topic pool needs a filter, separate from the judge.**

## What this means for "get the judge on the road tonight"

1. Fable can't mint gold — but zero-shot it's already ~Sonnet-parity once the
   gold sense-noise is removed. A cheap in-session judge is closer than the
   raw 0.167 suggested.
2. The re-grade queue writes itself: 10 quarantined + 6 flipped rows, re-graded
   through the tool at correct sense, both clean AND grow the final-form gold
   (latest-wins ts restores them automatically).
3. Next honest test: few-shot-calibrate Fable on the 6 named boundary lessons,
   then grade a FRESH unanchored batch and re-measure — target is Sonnet's
   0.332 on the *cleaned* gold, not this anchored 0.598.

## Artifacts
- Blind pairings + Fable verdicts + adjudications preserved in this session;
  quarantine records in `data-pipeline/grading/gold_sense_suspect.jsonl`.

## Re-baseline on the cleaned gold (2026-07-05)

After folding the adjudications into the gold (vintage floor + 10→2 quarantines +
6 taste-flips→dead + 8 sense-corrections), the Stage-2 Sonnet judge was
re-baselined via the canonical `run_axis` (OpenRouter Sonnet transport, k=6,
5 repeats, seed 0) over the cleaned **48-row** gold (17 live / 31 dead, 11 topics):

| | stale (noisy 127-row gold) | cleaned (48-row gold) |
|---|---|---|
| κ | 0.332 [0.278, 0.370] | **0.383 [0.307, 0.431]** |
| accuracy | 0.667 | **0.716** |
| majority | 0.566 | 0.579 |
| n_scored | 565 | 190 |

**Both κ and accuracy rose (+0.05 each) even as the corpus shrank 127→48** —
directional evidence that the sense-noise was a real ceiling, as the blind
experiment predicted. Not conclusive: the bands overlap (n=48 is underpowered).

**Error profile: the judge is conservative.** Confusion (rows=gold, cols=judge)
`[[99 dead-ok, 11 false-live], [43 live-called-dead, 37 live-ok]]` — 90%
precision on dead, but it **misses 54% of live** (43/80). The headroom is
live-recall, almost certainly the same subtle "affective-shadow" live pattern
Fable itself under-called (vertigo/combustion/pendulum). That — plus more gold
to tighten the band — is the next Track-A lever, not more sense-work.

## Affective-shadow live-recall tune (2026-07-05)

The re-baseline's error profile (misses 54% of live) pointed at one fix: teach
the judge the "affective shadow" pattern it was under-calling. Added a rubric
clause to the Stage-2 persona (commit f67e3b99) — a near-synonymous surface is
still LIVE when the vehicle imports a darker/self-consuming/inevitable-return
connotation the topic lacks — teaching the PRINCIPLE, citing no gold rows (that
would leak into LOTO folds). A/B, identical config:

| | baseline | + affective-shadow clause |
|---|---|---|
| κ | 0.383 [0.307, 0.431] | **0.469 [0.332, 0.635]** |
| accuracy | 0.716 | **0.747** |
| live-recall | 37/80 (46%) | **49/80 (61%)** |
| dead precision | 90% | 85% |

Mechanistically exactly on target: live false-negatives 43→31, a small
dead-precision trade for a large recall gain. κ 0.469 ≈ the ~0.47 human
intra-rater ceiling.

**Provisional, not validated.** Wide band + high per-repeat variance (0.33–0.67,
n=48), bands overlap the prior, and — the real caveat — the clause was *derived
from this corpus's own live examples*. Landing on the human ceiling on the
tuning corpus is a mild-overfit signature. The honest next test is **fresh gold**
(new topics/chains that had no hand in shaping the clause): does the recall gain
hold out-of-sample? That is the grading-scale lever, now with a sharp purpose.
