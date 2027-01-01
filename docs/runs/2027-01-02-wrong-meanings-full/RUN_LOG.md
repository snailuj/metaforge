# Full wrong-meanings run log

The owner said yes on 1 Jan 2027 to running the sense chooser over all 3,125 chains. The yes covers the run, not merging, deploying or using the result. Branch: `claude/project-thread-0kmw9v`. Results: `analysis/wrong-meanings/RESULTS.md`, "Full run".

| When (UTC, 1 Jan 2027) | What |
|---|---|
| 17:00 | Started. Branch restarted from main, word database and chain file checked against December's. |
| 17:02 | 125 prompts built with `analysis/wrong-meanings/full_run.py`. First 6 answered as a trial: 16 of 17 steps matched December's answers. |
| 17:17 | All 125 answered by 42 Haiku agents, three prompts each, no API key. Output written to a new file and checked. |

One agent sent a one-line "done" message to the project's coordinator by mistake. The brief then ruled that out, and it did not happen again.

Model use: about 7.2 million subagent tokens as the session counts them, most of them context read again between steps. The prompts themselves are 6.0 MB of text, about 1.5 million tokens.
