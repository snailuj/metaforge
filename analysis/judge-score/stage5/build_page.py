"""Write the 60 pairs into stage5/marking.html, in a fixed shuffled order.

Only what the retired grading tool showed for a live/dead call goes in: the
two words with their kind and meaning, and the path with each step's
meaning. No id, signature, source file, label or model output.

    python analysis/judge-score/stage5/build_page.py
"""
from __future__ import annotations

import json
import logging
import re
import sys
from pathlib import Path

import numpy as np

log = logging.getLogger("stage5.page")

HERE = Path(__file__).resolve().parent
PAGE = HERE / "marking.html"
PAIRS = HERE.parent / "data" / "stage5_pairs.jsonl"
PAGE_SEED = 20261228  # order the pairs are shown in; separate from the pick seed
BLOCK = re.compile(r'(<script type="application/json" id="pairs-data">)(.*?)(</script>)', re.S)


def _word(w: dict) -> dict:
    return {"word": w["word"], "kind": w["kind"], "meaning": w["meaning"]}


def _step(s: dict) -> dict:
    out = {"phrase": s["phrase"], "meaning": s["meaning"]}
    if s.get("head") and s["head"] != s["phrase"]:
        out["head"] = s["head"]
    return out


def payload(pairs: list[dict], seed: int) -> list[dict]:
    order = np.random.default_rng(seed).permutation(len(pairs))
    return [{"pair_id": pairs[i]["pair_id"], "topic": _word(pairs[i]["topic"]),
             "vehicle": _word(pairs[i]["vehicle"]), "chain": [_step(s) for s in pairs[i]["chain"]]}
            for i in order]


def encode(rows: list[dict]) -> str:
    # JSON inside <script> stays JSON, with each < written as \u003c.
    return json.dumps(rows, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")


def read_block(page: str) -> str:
    m = BLOCK.search(page)
    if not m:
        raise ValueError("marking.html has no pairs-data block")
    return m.group(2)


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(name)s %(message)s")
    pairs = [json.loads(line) for line in PAIRS.read_text().splitlines()]
    block = encode(payload(pairs, PAGE_SEED))
    page = PAGE.read_text()
    read_block(page)
    PAGE.write_text(BLOCK.sub(lambda m: m.group(1) + block + m.group(3), page, count=1))
    log.info("wrote %d pairs into %s", len(pairs), PAGE.name)
    return 0


if __name__ == "__main__":
    sys.exit(main())
