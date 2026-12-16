# Deep links that rebuild the graph

Status: proposal, 2026-12-16. Repo: snailuj/metaforge, branch `claude/project-thread-xa4wi4`.

## What a link holds

Today the address bar holds only the searched word (`#/word/run`). A reload or a shared link rebuilds that one search and drops every word you opened since.

The link will hold the recipe for the graph, not the graph itself:

- the word you first searched for,
- every word you opened by clicking, in the order you opened them,
- the home word (the one with the crown), if you moved home,
- which kinds of nearby words and which rarities you chose to show, if you changed them.

Examples:

| What you did | Link |
| --- | --- |
| Searched "run" | `#/word/run` (as today) |
| Searched "run", opened "sprint" then "dash" | `#/word/run?open=sprint,dash` |
| Same, then crowned "dash" as home | `#/word/dash?from=run&open=sprint,dash` |
| Same, with "more general words" ticked on (narrower and similar words stay hidden, as by default) | `...&hide=narrower,similar` |

Opening a link searches for the first word, opens each listed word in order, then moves home. The address bar keeps up as you click, so a reload rebuilds the graph too. Back and Forward behave as today: a search or a move home makes a new entry, a click does not.

## Why a recipe and not a copy of the graph

- Short: about 10 characters per opened word. Fifty opened words stay under 600 characters, inside what chat apps and email keep intact.
- Honest: every word on screen comes from the live word data. A link cannot make the graph show a word the thesaurus does not connect, because a listed word that is not on the graph when its turn comes is skipped.
- No server change, and no stored links to keep or clean up.

The cost is that the rebuild is close, not identical. The same words, links, home and filters come back, but the words settle into new positions and the camera frames them afresh. A far word that two neighbours could both reach may hang off the other one, because those far words arrive in a different order each time.

## Speed and cost

- Opening a link looks up every listed word at once (4 at a time, or through the many-words lookup if the search-speed thread adds one), then adds them in order. A 10-word link costs 10 lookups plus the usual nearby-word lookups.
- Opening a link never starts a forest, so it cannot spend model money.

## The forest (decided 2026-12-16: same forest, in this PR)

If a saved forest is on screen, the link names it: `&forest=<id>`. Opening the link fetches that one saved forest and lays it over the graph. It never asks the model for a new one.

Server changes:

- Every saved forest gets an id (the row id it already has in the forest cache). The forest answer and the final streamed event carry it, and so does each item in the saved list.
- `GET /forge/forest/saved?id=<id>` returns that one forest, read-only.
- Each word keeps at most 10 saved forests and deletes the oldest when an eleventh arrives. A link would break once its forest is pushed out. So a pushed-out forest is now set aside instead of deleted: it no longer comes up at random or in the saved list, but a link can still open it. The manual `forestcache clear` tool still deletes for real.

A forest that was never saved (the save failed, or it came back empty) has no id, so the link leaves it out. The path you had selected in the forest panel is not in the link.

## Review

Fill Override in the review pane (`/review-pane` opens it), or reply with `Item: override` lines where no pane is available. A blank Override keeps the proposal once you have reviewed this table; a blank cell alone does not authorise the work. The forest row was decided on the decision card. The 600-character figure is an estimate from average word length, not a measurement.

| Item | Proposed action | Override | Reason |
| --- | --- | --- | --- |
| Link holds a recipe | Store the first word, opened words in order, home and changed filters | | Short, always truthful to the word data, and needs no server change. |
| Address bar keeps up | Update the address on every click without adding a Back entry | | A reload keeps your graph, and copying the address bar is already a share. |
| Copy link control | Add a "Copy link" button beside the search box once a graph shows; on phones open the share sheet | | Phones hide the address bar, so sharing needs a visible control. |
| Filters in the link | Include only kinds and rarities you changed from the default | | The recipient should see the same words you saw. |
| Word limit | Hold at most 50 opened words in a link, and replay at most 50 | | Keeps links short and stops a crafted link from firing hundreds of lookups. |
| Missing words | Skip a listed word that is no longer nearby, and say "Some words from this link are no longer nearby" | | Word data changes between enrichment runs; failing the whole link would be worse. |
| Forest on screen | Link to the exact saved forest by id, in this PR | | Decided on the card: only the exact forest rebuilds what you saw. |
| Pushed-out forests | Set them aside instead of deleting them, so old links keep working | | Rows are small and only made by paid, capped requests, so keeping them costs little. |
| Selected forest path | Leave it out | | It is a passing highlight, and it would make links much longer. |
| Camera and positions | Leave them out | | The words settle afresh on every load, so a stored camera would point at the wrong place. |

Evidence (not for review): current hash route written at `web/src/components/mf-app.ts:442-448`, read at `:373-377` and `:532-535`; click expansion at `:561-599`; home move at `:494-526` keeps every node (`web/src/graph/transform.ts:230-273`); saved forests carry no id (`web/src/types/api.ts:69-77`); forest cache table and eviction in `api/internal/forestcache/store.go:26-35` and `:154-161`; pool size 10 at `api/cmd/metaforge/forest.go:27`; glimpse arrival order at `mf-app.ts:625-675`.
