"""Render items.jsonl as blind label sheets, whole chains together, parts mixed.

Usage: make_sheets.py OUT_DIR [N_SHEETS]
"""
from __future__ import annotations

import json
import string
import sys
from pathlib import Path

from prepare import HERE, h, read_jsonl

LETTERS = [*string.ascii_uppercase, *(a + b for a in "ABCD" for b in string.ascii_uppercase)]


def render(item: dict) -> str:
    chain = " > ".join(f"[{p}]" if i == item["step"] else p for i, p in enumerate(item["chain"]))
    lines = [f"id: {item['id']}", f"chain: {chain}",
             f"step: {item['phrase']}   (head word: {item['head']})", f"gloss: {item['gloss']}"]
    lines += [f"  {letter}. ({c['pos']}) {c['definition']}"
              for letter, c in zip(LETTERS, item["candidates"], strict=False)]
    if not item["candidates"]:
        lines.append("  (no senses listed)")
    return "\n".join(lines)


def main() -> None:
    out, n = Path(sys.argv[1]), int(sys.argv[2]) if len(sys.argv) > 2 else 8
    out.mkdir(parents=True, exist_ok=True)
    chains: dict[str, list[dict]] = {}
    for item in read_jsonl(HERE / "data" / "items.jsonl"):
        assert len(item["candidates"]) <= len(LETTERS), item["id"]
        chains.setdefault(item["chain_signature"], []).append(item)
    order = sorted(chains, key=lambda s: h("sheet", s))
    for k in range(n):
        blocks = [render(i) for sig in order[k::n] for i in chains[sig]]
        (out / f"sheet_{k + 1}.txt").write_text("\n\n".join(blocks) + "\n", encoding="utf-8")
        print(f"sheet_{k + 1}", len(blocks))


if __name__ == "__main__":
    main()
