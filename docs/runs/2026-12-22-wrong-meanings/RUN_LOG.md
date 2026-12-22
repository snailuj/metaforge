# Wrong-meanings run log

Autonomous build mode until 12:00 PM NZDT Sat 2 Jan 2027 (23:00 UTC Fri 1 Jan 2027).

Resume here after a stop. Method: `analysis/wrong-meanings/DESIGN.md`. Branch: `claude/project-thread-0kmw9v`.

| When (UTC) | What |
|---|---|
| 22 Dec 20:05 | Split frozen before any held-out pick was read: 120 held-out topics, 80 work topics, the owner's 24 July chains. 708 picks in all. |
| 22 Dec 20:20 | Labels in. Work topics: a listed sense fits in 127 of 146 wrong picks. Chooser prompt v2 frozen (DESIGN.md, "Frozen choice"). Next: answer held-out and owner prompts, then score once with score.py. |
| 22 Dec 20:25 | Held-out scored once: wrong picks 42.6% to 7.2%, 97.7% of right picks kept. Owner-named senses 40 to 42 of 51. See `analysis/wrong-meanings/RESULTS.md`. Next: independent check, private page, one pull request. |
| 22 Dec 20:46 | Independent check done: figures recompute, tests and write-up had gaps, now closed. Labels tested against the owner's 51 named senses: they favour the chooser (RESULTS.md, "Checks against the owner"). The private page is made (source `/mnt/project-files/writeups/wrong-meanings/index.html`). 16 of 16 planned breaks turned their test red. Next: open the one pull request, then the run is finished. |

## Setup on a fresh machine

- `git show origin/metaphor-graph/phrase-as-node:data-pipeline/output/pan_migration/chain-topics_stock_v2.jsonl` gives the chains; the owner's grades are on `origin/grading-data`.
- The word database: load the `synsets` and `lemmas` tables of `data-pipeline/output/baseline_lexicon.sql.gz` into sqlite. Every sense id and definition in the July sense inventory matches it (14,662 of 14,662), so the server's database is not needed.
