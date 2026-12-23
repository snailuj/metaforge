"""Run the production chooser prompt on the sampled chains through saved files.

No model command line is available where this run happens, so the exact prompts
of data-pipeline/scripts/sense_chooser.py go to files, an agent on the named
model answers each one, and its raw reply is kept.

  run_chooser.py prompts STOCK DB DIR PART...
  run_chooser.py collect STOCK DB DIR NAME PART...   -> data/picks_NAME.jsonl
"""
from __future__ import annotations

import json
import sqlite3
import sys
from pathlib import Path

from prepare import HERE, h, read_jsonl, write_jsonl

import sense_chooser as sc  # noqa: E402  prepare puts data-pipeline/scripts on the path


def batches(stock: Path, db: str, parts: list[str]):
    chains = json.loads((HERE / "data" / "split.json").read_text())["chains"]
    by_sig = {r["chain_signature"]: r for r in read_jsonl(stock)}
    checks = read_jsonl(HERE / "data" / "owner_checks.jsonl")
    owner = {r["chain_signature"]: r["record"] for r in checks}
    chains["owner"] = list(owner)
    by_sig = {**by_sig, **owner}
    conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    for part in parts:
        sigs = chains[part]
        for k in range(0, len(sigs), sc.BATCH_CHAINS):
            steps = [{**s, "id": h("item", sig, str(s["index"]))[:12], "sig": sig,
                      "old": by_sig[sig]["chain"][s["index"]]["synset_id"]}
                     for sig in sigs[k:k + sc.BATCH_CHAINS] for s in sc.steps_of(conn, by_sig[sig])]
            yield f"{part}_{k // sc.BATCH_CHAINS + 1}", steps


def main() -> None:
    mode, stock, db, folder = sys.argv[1], Path(sys.argv[2]), sys.argv[3], Path(sys.argv[4])
    if mode == "prompts":
        folder.mkdir(parents=True, exist_ok=True)
        for name, steps in batches(stock, db, sys.argv[5:]):
            (folder / f"{name}.txt").write_text(sc.build_prompt(steps), encoding="utf-8")
            print(name, len(steps))
        return
    rows, unanswered = [], 0
    for name, steps in batches(stock, db, sys.argv[6:]):
        chosen = sc.parse_reply(json.loads((folder / f"{name}.reply.json").read_text()), steps)
        unanswered += len(steps) - len(chosen)
        rows += [{"id": s["id"], "chain_signature": s["sig"], "step": s["index"],
                  "synset_id": chosen.get(k, s["old"])} for k, s in enumerate(steps)]
    write_jsonl(HERE / "data" / f"picks_{sys.argv[5]}.jsonl", rows)
    print(len(rows), "picks,", unanswered, "kept the old pick")


if __name__ == "__main__":
    main()
