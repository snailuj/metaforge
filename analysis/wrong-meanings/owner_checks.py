"""Collect the vehicle words whose right sense the owner named by hand.

  owner_checks.py SENSE_LABELS CHAINS...   -> data/owner_checks.jsonl

Each row holds the chain, the sense the owner wants and the snapper's pick now.
The last label on a chain wins. Topic labels are left out because the chooser
never touches a topic, and chains that are no longer in any file cannot be scored.
"""
from __future__ import annotations

import sys
from pathlib import Path

from prepare import HERE, read_jsonl, write_jsonl


def wanted(label: dict) -> str | None:
    if label["verdict"] == "wrong":
        return label["intended_synset_id"]
    return label["snapped_synset_id"] if label["verdict"] == "right" else None


def main() -> None:
    last = {x["chain_signature"]: x for x in read_jsonl(Path(sys.argv[1]))
            if x["role"] == "vehicle" and x["chain_signature"]}
    chains: dict[str, dict] = {}
    for path in sys.argv[2:]:
        for rec in read_jsonl(Path(path)):
            chains.setdefault(rec["chain_signature"], rec)
    named = {sig: wanted(x) for sig, x in last.items() if wanted(x)}
    rows = [{"chain_signature": s, "want": w, "today": chains[s]["vehicle_synset_id"],
             "record": chains[s]} for s, w in sorted(named.items()) if s in chains]
    write_jsonl(HERE / "data" / "owner_checks.jsonl", rows)
    print(len(named), "named by the owner,", len(rows), "still in the chain files")


if __name__ == "__main__":
    main()
