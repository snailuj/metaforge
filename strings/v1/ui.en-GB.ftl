## Core Thesaurus — UI strings (en-GB)

search-placeholder = Search for a word…
search-aria-label = Search the thesaurus

status-idle = Type a word to explore
# The word-of-the-day line under it. Only the first part is the link.
wotd-offer-link = Try it with { $word }
wotd-offer-rest = , the Metaforge word of the day.
status-loading = Looking up…
error-generic = Something went wrong. Please try again.

results-word-not-found = "{$word}" was not found in the thesaurus.
results-aria-label = Thesaurus results
results-synonyms = Synonyms
results-broader = Broader terms
results-narrower = Narrower terms
results-similar = Similar
results-antonyms = Antonyms
results-collocations = Often with

## Register & connotation badges
register-formal = formal
register-informal = informal
register-slang = slang
connotation-positive = positive
connotation-negative = negative

word-chip-title = Click to look up, right-click to copy
toast-copied = Copied "{$word}"

## Rarity badges
rarity-common = common
rarity-unusual = unusual
rarity-rare = rare

## Collapsible results panel
panel-expand = Explore »
panel-collapse-label = Collapse results panel

## HUD filter toggles
filter-common = Common
filter-unusual = Unusual
filter-rare = Rare
filter-aria-label = Filter by word rarity

## Graph relation toggles (results panel)
graph-relations-label = Also on the graph:
graph-relation-hyponym = Hyponyms
graph-relation-hypernym = Hypernyms
graph-relation-similar = Similar

## Opening a shared link
deep-link-words-missing = Some words from this link are no longer nearby.
deep-link-forest-missing = The forest from this link is no longer saved.

## Sharing the graph (the button beside the search box)
link-copy = Copy link
link-share = Share link
link-copied = Link copied.
link-copied-partial = Link copied. It brings back the first { $count } words you opened.
link-shared-partial = This link brings back the first { $count } words you opened.
link-copy-failed = Couldn’t copy the link. Copy it from the address bar instead.

## Graph navigation (the home star, and Undo)
home-make = Make { $word } the home star
recentre-failed = Couldn’t make “{ $word }” the home star. Try again in a moment.
undo-action = Undo
undo-recentred = { $word } is now the home star
undo-started-over = Started afresh at { $word }

## Reach picker (in the search box, and beside a clicked word)
reach-label = How far to reach
reach-close = Close words
reach-neighbours = Their neighbours
reach-further = One step further

## Canvas graph (the mf-canvas-graph renderer)
graph-label = Word graph
graph-keys = Drag to turn the graph around the current word. Move with W, A, S and D or the arrow keys. Hold Shift and drag, or hold Shift and press an arrow key, to look around. The home star, the word the graph is built around, wears a crown. Open a word and two controls appear beside it: a crown button, which makes that word the home star, and three rings, which set how far to reach for more words. Every word is also listed in the panel.
graph-return = Return to { $word }
graph-load-failed = The graph could not load. Reload the page to try again.

## Metaphor forest panel
forest-heading = Metaphor forest
forest-intro = Grow fresh metaphors for “{ $word }”. Each one is a path of shared qualities, drawn on the graph.
forest-max-steps = Max steps
forest-steps-option = { $n ->
    [one] 1 step
   *[other] { $n } steps
  }
forest-forge = Forge
forest-forge-new = New forest
forest-forging = Forging…
forest-cancel = Cancel
forest-show-on-graph = Show on graph
forest-loading = Forging metaphors for “{ $word }”. This can take up to a minute.
forest-loading-kept = Forging a new forest for “{ $word }”. The current one stays until it arrives.
forest-streaming = { $n ->
    [0] Forging… no metaphors so far
    [one] Forging… 1 metaphor so far
   *[other] Forging… { $n } metaphors so far
  }
forest-found = { $n ->
    [one] Found 1 metaphor
   *[other] Found { $n } metaphors
  } for “{ $word }”. { $live ->
    [0] None are live.
    [one] 1 is live.
   *[other] { $live } are live.
  }
forest-saved-label = Saved forests
forest-saved-position = Saved forest { $index } of { $total }
forest-saved-count = { $total ->
    [one] 1 saved forest
   *[other] { $total } saved forests
  }
forest-saved-prev = Previous saved forest
forest-saved-next = Next saved forest
forest-browsed = Saved forest { $index } of { $total }: { $n ->
    [one] 1 metaphor
   *[other] { $n } metaphors
  }, { $live } live.
forest-empty = No metaphors passed the quality check for “{ $word }” this time. The forge tried { $generated } and kept none. Press Forge to try again, or look up another word.
forest-empty-kept = The new forest had no metaphors that passed the quality check, so your last forest is still shown. Press New forest to try again.
forest-cancelled = Forging stopped.
forest-cancelled-kept = Forging stopped. Your last forest is still shown.
forest-error-invalid-word = “{ $word }” can’t be forged. The forge takes words and short phrases made of letters, spaces, hyphens and apostrophes, up to 40 characters. Look up a different word to try again.
forest-error-unknown-word = We don’t know “{ $word }” yet, so we can’t grow a forest for it. Try a word the thesaurus shows.
forest-error-busy = The forge is busy right now. Try again in { $seconds ->
    [one] 1 second
   *[other] { $seconds } seconds
  }.
forest-error-busy-soon = The forge is busy right now. Try again in a moment.
forest-error-failed = The forge couldn’t grow a forest this time. Try again; each try can give different metaphors.
forest-error-not-configured = The metaphor forest isn’t turned on for this server. The thesaurus still works. Ask the site owner to turn the forest on.
forest-error-not-stored = There’s no forest for “{ $word }” yet. { $suggestions ->
    [0] Try another word.
    [one] Try this one:
   *[other] Try one of these:
  }
forest-error-no-new-forests = We can’t make new forests right now. { $saved ->
    [0] This one is still here.
    [one] This one is still here.
   *[other] You can still look through the saved ones.
  }{ $suggestions ->
    [0] { "" }
   *[other] { " " }Or try another word:
  }
forest-not-stored-steps = There’s no { $n }-step forest for “{ $word }” yet, but there is a { $stored }-step one.
forest-show-stored = Show the { $n }-step forest
forest-loading-stored = Getting the saved forest…
forest-error-stored-unavailable = That forest isn’t available right now. Try another word.
forest-error-timeout = The forge took too long and stopped. Try again, or choose fewer steps.
forest-error-network = Couldn’t reach the server. Check your connection, then try again.
forest-error-kept = Your last forest is still shown.
forest-list-label = Metaphors for “{ $word }”, best first
forest-legend = Live means the judge rated it 7 or more out of 10.
forest-live = Live
forest-score = Score { $score } out of 10
forest-path-label = Path from “{ $source }” to “{ $endpoint }”
forest-joined-by = joined by
forest-highlight = Highlight path
forest-highlight-name = Highlight the path to “{ $endpoint }”
forest-lookup = Look up
forest-lookup-name = Look up “{ $endpoint }” in the thesaurus
forest-sheet-show = { $n ->
    [one] Show 1 metaphor
   *[other] Show { $n } metaphors
  }
forest-sheet-hide = Hide metaphors
forest-sheet-minimise = Minimise forest panel
forest-sheet-restore = Show forest panel
forest-lookup-missing = “{ $word }” isn’t in the thesaurus. Your forest is unchanged.

## Source link (bottom left, browse mode)
source-link = Source on GitHub
source-link-new-tab = (opens in a new tab)

## Activity (progress) panel, bottom right in browse mode
progress-heading = Activity
progress-toggle = Activity
progress-toggle-busy = Activity: still loading
progress-label-foraging = Foraging ...
progress-label-forging = Forging ...
progress-label-fording = Fording ...
progress-label-foresting = Foresting ...
progress-log-label = Activity log
progress-summary = Still loading { $items }. More will appear on the graph.
progress-summary-idle = Everything has loaded.
progress-empty = Nothing has loaded yet. Look up a word and its progress shows here.
progress-pending-lookup = the word “{ $word }”
progress-pending-nearby = { $n ->
    [one] 1 nearby word
   *[other] { $n } nearby words
}
progress-pending-opened = { $n ->
    [one] 1 opened word
   *[other] { $n } opened words
}
progress-pending-forest = the metaphor forest
progress-line-lookup = Looked up { $word }: { $senses ->
    [one] 1 sense
   *[other] { $senses } senses
}, { $words ->
    [one] 1 word
   *[other] { $words } words
}.
progress-line-lookup-failed = Could not look up “{ $word }”. Search for it again to retry.
progress-line-nearby = Fetching nearby words: { $done } of { $total }.
progress-line-nearby-failed = { $n ->
    [one] 1 nearby word
   *[other] { $n } nearby words
} could not be fetched. Click a word to try it again.
progress-line-expanded = Opened { $word }: { $words ->
    [one] 1 word
   *[other] { $words } words
}.
progress-line-expand-failed = Could not open “{ $word }”. Click it again to retry.
progress-line-forging = Forging metaphors: { $drafted ->
    [one] 1 path
   *[other] { $drafted } paths
} drafted, { $kept } kept, { $dropped } dropped.
progress-line-retrying = The first draft was thin, so the forge is drafting more.
progress-line-judging = Judging metaphors for ‘{ $word }’.
progress-line-forest-ready = Metaphor forest ready: { $n ->
    [one] 1 metaphor
   *[other] { $n } metaphors
} kept.
progress-line-forest-failed = The metaphor forest could not be grown. The forest panel says what to try next.
progress-line-forest-cancelled = Forging stopped.
progress-line-all-loaded = All loaded.

## Lookup overlay, over the graph while nearby words load
lookup-overlay-heading = Leafing through nearby words
lookup-overlay-paused = The graph is paused while they arrive. The full log stays in Activity, bottom right.
lookup-overlay-progress-label = Nearby words fetched

## Header bar across the top: the name links to the front page
nav-home = Metaforge
nav-home-label = Metaforge front page
