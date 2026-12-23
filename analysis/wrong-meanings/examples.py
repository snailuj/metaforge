"""Pick ten held-out examples by hash, so nobody chose the flattering ones.

Six fixed, two broken and two still wrong, first by salted hash within each group,
at most one per topic. Writes data/examples.json.
"""
from __future__ import annotations

import json

from labels import DATA, is_right, load_items, load_labels, merge
from prepare import h, read_jsonl

WANT = (("fixed", 6), ("broken", 2), ("still wrong", 2))


def main() -> None:
    items = {k: i for k, i in load_items().items() if i["part"] == "held_out"}
    a, b, c = (load_labels(x) for x in "abc")
    today = {r["id"]: r["synset_id"] for r in read_jsonl(DATA / "today.jsonl")}
    picks = {r["id"]: r["synset_id"] for r in read_jsonl(DATA / "picks_held_out.jsonl")}
    groups: dict[tuple, str] = {(False, True): "fixed", (True, False): "broken",
                                (False, False): "still wrong", (True, True): "right"}
    out, used = [], set()
    for group, n in WANT:
        taken = 0
        for k in sorted(items, key=lambda k: h("example", k)):
            i, fit = items[k], merge(a[k], b[k], c.get(k))["fit"]
            if groups[is_right(today[k], fit), is_right(picks[k], fit)] != group:
                continue
            if i["topic_synset_id"] in used or taken == n:
                continue
            say = {s["synset_id"]: s["definition"] for s in i["candidates"]}
            used.add(i["topic_synset_id"])
            taken += 1
            out.append({"group": group, "chain": i["chain"], "step": i["step"],
                        "phrase": i["phrase"], "gloss": i["gloss"],
                        "today": say.get(today[k]), "chooser": say.get(picks[k]),
                        "accepted": [say[s] for s in fit]})
    (DATA / "examples.json").write_text(json.dumps(out, indent=1, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
