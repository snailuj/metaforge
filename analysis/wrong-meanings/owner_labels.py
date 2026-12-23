"""Do the blind labels accept the sense the owner named, on the owner's 51 words?

  owner_labels.py import DIR NAME   sheet lines -> data/owner_labels_NAME.jsonl
  owner_labels.py                   prints and writes data/score_owner_labels.json
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

from labels import DATA, import_labels, is_right
from prepare import read_jsonl, write_jsonl


def main() -> None:
    items = {i["id"]: i for i in read_jsonl(DATA / "owner_items.jsonl")}
    if sys.argv[1:2] == ["import"]:
        write_jsonl(DATA / f"owner_labels_{sys.argv[3]}.jsonl",
                    import_labels(Path(sys.argv[2]), items))
        return
    checks = {r["chain_signature"]: r for r in read_jsonl(DATA / "owner_checks.jsonl")}
    picks = {(r["chain_signature"], r["step"]): r["synset_id"]
             for r in read_jsonl(DATA / "picks_owner.jsonl")}
    out = {"words": len(items)}
    for name in "ab":
        labels = {r["id"]: r["fit"] for r in read_jsonl(DATA / f"owner_labels_{name}.jsonl")}
        n = {"accepts_owner_sense": 0, "today_right": 0, "chooser_right": 0,
             "chooser_right_but_not_owner_sense": 0}
        for key, item in items.items():
            check = checks[item["chain_signature"]]
            chosen = picks[item["chain_signature"], item["step"]]
            n["accepts_owner_sense"] += check["want"] in labels[key]
            n["today_right"] += is_right(check["today"], labels[key])
            n["chooser_right"] += is_right(chosen, labels[key])
            n["chooser_right_but_not_owner_sense"] += (is_right(chosen, labels[key])
                                                       and chosen != check["want"])
        out[name] = n
    (DATA / "score_owner_labels.json").write_text(json.dumps(out, indent=1) + "\n")
    print(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
