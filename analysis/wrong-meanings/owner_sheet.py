"""Blind label items for the 51 vehicle words whose sense the owner named.

Tests the labels, not the chooser: do blind labellers accept the owner's sense?

  owner_sheet.py DB OUT_FILE   -> data/owner_items.jsonl and a label sheet
"""
from __future__ import annotations

import sqlite3
import sys
from pathlib import Path

from make_sheets import render
from prepare import HERE, candidates, h, read_jsonl, write_jsonl


def main() -> None:
    conn = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
    items = []
    for row in read_jsonl(HERE / "data" / "owner_checks.jsonl"):
        chain, sig = row["record"]["chain"], row["chain_signature"]
        step = chain[-1]
        key = h("owner", sig)[:12]
        found = candidates(conn, step["phrase"], step["head"], row["today"])
        items.append({"id": key, "chain_signature": sig, "step": len(chain) - 1,
                      "chain": [s["phrase"] for s in chain], "phrase": step["phrase"],
                      "head": step["head"], "gloss": step["gloss"],
                      "candidates": sorted(found, key=lambda c: h("order", key, c["synset_id"]))})
    write_jsonl(HERE / "data" / "owner_items.jsonl", items)
    Path(sys.argv[2]).write_text("\n\n".join(render(i) for i in items) + "\n", encoding="utf-8")
    offered = {i["chain_signature"]: {c["synset_id"] for c in i["candidates"]} for i in items}
    missing = [r for r in read_jsonl(HERE / "data" / "owner_checks.jsonl")
               if r["want"] not in offered[r["chain_signature"]]]
    print(len(items), "items,", len(missing), "where the owner's sense is not listed")


if __name__ == "__main__":
    main()
