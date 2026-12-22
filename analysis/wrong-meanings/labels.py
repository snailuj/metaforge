"""Turn label sheets into sense sets, merge the labellers, and measure agreement.

  labels.py import DIR NAME     sheet lines (letters) -> data/labels_NAME.jsonl (sense ids)
  labels.py disputes OUT_FILE   blind sheet of the items where labellers a and b differ
"""
from __future__ import annotations

import sys
from collections import Counter
from pathlib import Path

from make_sheets import LETTERS, render
from prepare import HERE, h, read_jsonl, write_jsonl

DATA = HERE / "data"
MODIFIERS = {"picks", "new", "plain", "none"}


def load_items() -> dict[str, dict]:
    return {i["id"]: i for i in read_jsonl(DATA / "items.jsonl")}


def load_labels(name: str) -> dict[str, dict]:
    return {r["id"]: r for r in read_jsonl(DATA / f"labels_{name}.jsonl")}


def import_labels(src: Path, items: dict[str, dict]) -> list[dict]:
    """Letters to sense ids. Refuses unknown ids, letters, words and repeats."""
    rows: dict[str, dict] = {}
    for path in sorted(src.glob("*.jsonl")):
        for raw in read_jsonl(path):
            item = items[raw["id"]]
            if raw["id"] in rows:
                raise ValueError(f"{raw['id']} labelled twice")
            if raw["modifier"] not in MODIFIERS:
                raise ValueError(f"{raw['id']}: modifier {raw['modifier']!r}")
            by_letter = dict(zip(LETTERS, item["candidates"], strict=False))
            rows[raw["id"]] = {"id": raw["id"], "modifier": raw["modifier"],
                               "fit": sorted(by_letter[x]["synset_id"] for x in raw["fit"])}
    return [rows[i] for i in items if i in rows]


def majority(labels: list[dict]) -> set[str]:
    """Senses accepted by more than half of the labels given."""
    votes = Counter(s for lab in labels for s in lab["fit"])
    return {s for s, n in votes.items() if n * 2 > len(labels)}


def merge(a: dict, b: dict, third: dict | None) -> dict:
    """The agreed sense set and modifier role. A split role with no third vote is 'split'."""
    if set(a["fit"]) == set(b["fit"]):
        fit = set(a["fit"])
    elif third is None:
        raise ValueError(f"{a['id']}: labellers differ and there is no third label")
    else:
        fit = majority([a, b, third])
    roles = Counter(x["modifier"] for x in (a, b, third) if x)
    role, n = roles.most_common(1)[0]
    return {"id": a["id"], "fit": sorted(fit), "modifier": role if n >= 2 else "split"}


def is_right(pick: str | None, fit: list[str]) -> bool:
    """No sense picked is right only when no listed sense fits."""
    return pick in fit if pick else not fit


def kappa(x: list, y: list) -> float:
    n = len(x)
    seen = sum(p == q for p, q in zip(x, y, strict=True)) / n
    cx, cy = Counter(x), Counter(y)
    chance = sum(cx[k] * cy[k] for k in cx) / n**2
    return 1.0 if chance == 1 else (seen - chance) / (1 - chance)


def main() -> None:
    items = load_items()
    if sys.argv[1] == "import":
        rows = import_labels(Path(sys.argv[2]), items)
        write_jsonl(DATA / f"labels_{sys.argv[3]}.jsonl", rows)
        print(len(rows), "of", len(items))
    elif sys.argv[1] == "disputes":
        a, b = load_labels("a"), load_labels("b")
        ids = sorted((i for i in items if a[i]["fit"] != b[i]["fit"]), key=lambda i: h("third", i))
        Path(sys.argv[2]).write_text("\n\n".join(render(items[i]) for i in ids) + "\n")
        print(len(ids), "of", len(items))


if __name__ == "__main__":
    main()
