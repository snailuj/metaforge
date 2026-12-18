# Reach picker

How far a search or a clicked word reaches for more words, as a control. It is
built in `web/src/components/mf-reach-picker.ts` and sits in two places: at the
end of the search box (`web/src/components/mf-search-bar.ts`) and beside the
last clicked word, next to its crown (`web/src/components/mf-force-graph.ts`,
`besideHome` and `placeReachPicker`). The approved plan is
`/mnt/project-files/plans/2026-12-17-reach-picker-and-bloom.md`.

## What it looks like

A dot (the word) and three rings spreading out from it: a whole ring round the
dot, then two wider arcs, joined by a track. Each ring is its own 44 px button
in a radio group named "How far to reach". The rings out to the current reach
are solid and the track is lit to them; a bead sits on the current ring; rings
past it are thin and dotted. The words ("How far to reach" and the ring's name:
"Close words", "Their neighbours", "One step further") show on hover, on
keyboard focus, and for 1.6 s after a choice made here.

Why three 44 px buttons and not one button that opens the rings: the owner
ruled the picker shows "always, in the search box as well as around a clicked
word". Three buttons keep every choice one tap away and on screen, with no
popover to open, close or carry along beside a moving word. Rings drawn truly
concentric at 44 px apart would be nearly flat lines, so the outer two are
drawn as wider arcs, like ripples.

Why no caption at rest: the search row holds the input, and a resting caption
there would crowd it on a phone. The words come with hover, focus and a tap.

## State machine

User rulings, verbatim, from the owner's answers on the timeline:

- On the reach for later searches: "keep it".
- On when to show the picker: "always, in the search box as well as around a clicked word".

The picker only asks. It emits `mf-reach-change` and shows the reach its owner
passes back; mf-app holds the one reach and passes it to both copies.

### The rings (both copies)

| State | When | What the player sees |
| --- | --- | --- |
| Resting at r | no ring hovered or keyboard-focused, nothing just chosen here | rings 1 to r solid, track lit to r, bead on r, rings past r dotted; ring r is checked and is the group's one tab stop |
| Named n at r | ring n hovered (fine pointer only), keyboard-focused, or just chosen here (n is r) | Resting, plus the words for ring n under the rings, or over them where the owner asks |

| State | Event | Result |
| --- | --- | --- |
| any at r | tap, click, Enter or Space on ring n, n not r | sends mf-reach-change with n; the app stores n and refills or trims its queue; both copies rest at n; this copy is Named n for 1.6 s |
| any at r | the same on ring r | nothing sent: it is already the reach. Repeated, it stays that way (idempotent) |
| any | Right or Down on ring k | focus moves to k + 1 (3 goes round to 1) and chooses it. Repeated, it steps round the three (a cycle). Undo: Left or Up |
| any | Left or Up on ring k | focus moves to k - 1 (1 goes round to 3) and chooses it |
| any, right-to-left page | Left or Right | swapped, so Left steps outward, as the rings spread leftward |
| any | any other key | nothing; the key is left alone |
| any | hover or keyboard focus on ring n | Named n; leaving it goes back to Resting, or to the focused ring's words |
| Named after a choice | 1.6 s pass | Resting. A second choice within them starts the 1.6 s again |
| any | the reach changed elsewhere (the other copy) | rests at the new reach; names nothing here |
| any | the strings file loads after the rings drew | the words are drawn again (the search bar asks, when the app passes it its own loaded words) |

The only change a choice makes is the stored reach, and choosing the old ring
undoes it. Words already on the graph stay when the reach drops (the plan's
rule), so lowering the reach does not take back words a raise loaded.

### Beside the clicked word (placement)

| State | When | What the player sees |
| --- | --- | --- |
| Absent | no word offered, the central word clicked, or the graph locked while nearby words load (the app passes no reach) | no picker, nothing to focus |
| Hidden | the offered word is not drawn: filtered out, behind the viewer, or off the canvas | hidden with the crown, not focusable |
| Shown | the offered word is drawn | in the crown's row, on the side away from the word's label, or the other side where its own has no room, and moved clear of the label if it would still cover it; its words go on the side away from the word |

| State | Event | Result |
| --- | --- | --- |
| Shown or Hidden | the graph locks | Absent. Focus inside it goes nowhere and is remembered |
| Absent, word still offered | the lock lifts | Shown at the next frame. Focus returns to the current ring if the lock took it, unless the player has put focus somewhere since |
| Shown | the word stops being drawn | Hidden, with the crown |
| Hidden | the word is drawn again | Shown |
| any | another word is clicked | follows the new word; the central word gives Absent |

The search box copy has no placement states: it is always shown, and stays
usable while the graph is locked.

Presentation tells every state apart where behaviour differs. Absent and Hidden
look alike, and neither takes any gesture.

## UX floor record

Each item of `~/.claude/skills/ux-floor/SKILL.md`, met or with a reasoned N/A.

| Item | Record |
| --- | --- |
| 1 contrast | Met. Gold `--colour-accent-gold` on the navy background is about 8:1, the words on `--colour-panel-deep` 6.9:1 and higher, the focus ring gold. Colours come from tokens only. |
| 2 semantic elements | Met. Each ring is a `button` with `role="radio"` and a name, inside a `role="radiogroup"` named "How far to reach"; the drawing is `aria-hidden`. |
| 3 keyboard | Met. One tab stop (the current ring), arrows move and choose, Enter and Space choose through the button's own click, and a 2 px gold focus ring shows. No modal, so no focus trap. Focus taken by a lock comes back. |
| 4 touch targets | Met. Each ring's button is 44 by 44 px. |
| 5 not colour alone | Met. Lit rings are solid and thicker, unlit ones thin and dotted, the current ring carries a bead, and `aria-checked` marks it. |
| 6 reduced motion | Met. Both transitions sit inside `prefers-reduced-motion: no-preference`. |
| 7 automated audit | N/A: the repo has no axe or similar. Chromium's accessibility tree was read instead: a radiogroup "How far to reach" with three named radios, one checked. |
| 8 visible label | Met in part. The label is programmatic, and visible on hover, keyboard focus and for 1.6 s after a tap, not at rest, because a resting caption crowds the search input on a phone. |
| 9, 10 validation, failed submit | N/A: nothing to validate or submit. |
| 11, 13 async outcomes, recovery | N/A for the picker: the lookups a choice starts already show in the lookup overlay and the activity panel, with their own failures. |
| 12 single flight | Met. A choice is applied at once by the app; the current ring sends nothing again. |
| 14, 15 destructive actions | N/A: a choice removes nothing; words on the graph stay. |
| 16 specific verbs | N/A: no call to action; the rings are choices. |
| 17, 18 errors, empty states | N/A: the picker has neither. |
| 19 one term | Met. "How far to reach" and the three names are the only words, from `strings/v1/ui.en-GB.ftl`. |
| 20, 21 multi-step flow, navigation | N/A: not a flow or navigation. |
| 22 text sizes and spacing | Met. The words use 0.75rem and 1rem, both on the app's scale, and spacing comes from the space tokens. |
| 23 images | Met. The SVG drawing is decorative and `aria-hidden`. |
| 24 light and dark, 200% zoom | Dark only: the app has no light token set, so light mode is N/A. At 195 px wide (200% on a 390 px phone) the rings wrap to their own line in the search box, with no sideways scroll. |
| 25 right-to-left | Met. The picker uses logical properties; under `dir="rtl"` the rings mirror and Left and Right swap. One exception: beside the word it is anchored with `left`, because the frame loop places it in canvas pixels, as it does the crown. |
