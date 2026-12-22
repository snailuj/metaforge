"""The two no-model baselines in DESIGN.md: the most common noun sense, and word overlap.

  rules.py DB INVENTORY   -> data/picks_common.jsonl, data/picks_rules.jsonl (work and July)

DB is the sqlite copy of the lexicon with synsets, lemmas and relations. INVENTORY
is sense_inventories_provisional.jsonl from the grading-data branch (use counts).
Word overlap compares gloss, phrase and chain words with each sense's definition,
synonyms and related senses, weighted by rarity. The 48 settings are tried on the
work and July labels and the best is kept, so its score there is optimistic.
"""
from __future__ import annotations

import itertools
import math
import re
import sqlite3
import sys
from collections import Counter, defaultdict
from functools import lru_cache
from pathlib import Path

from labels import DATA, is_right, load_items, load_labels, merge
from nltk.stem import PorterStemmer
from prepare import read_jsonl, write_jsonl

STEMMER = PorterStemmer()
STOP = set("a an the of to in on or and that which is are be by for with as from it its at into "
           "this something someone one used use having being usually especially often not than "
           "other any some who has have been was were their his her can may etc e g such so but "
           "if when where".split())
# related-sense weight, synonym weight, noun bonus, use-count weight, whole-phrase bonus, chain weight
GRID = list(itertools.product((0, .3), (.5, 1), (.1, .3), (0, .02, .05), (1,), (0, .3)))


@lru_cache(None)
def stem(word: str) -> str:
    return STEMMER.stem(word)


def words(text: str) -> list[str]:
    return [stem(w) for w in re.findall(r"[a-z]+", text.lower()) if w not in STOP and len(w) > 1]


class Lexicon:
    def __init__(self, conn: sqlite3.Connection, inventory: Path, wanted: set[str]):
        self.defs = dict(conn.execute("SELECT synset_id, definition FROM synsets"))
        self.names = defaultdict(list)
        for lemma, sid in conn.execute("SELECT lemma, synset_id FROM lemmas"):
            self.names[sid].append(lemma)
        self.related = defaultdict(list)
        for src, dst in conn.execute("SELECT source_synset, target_synset FROM relations"):
            if src in wanted:
                self.related[src].append(dst)
        self.df = Counter(w for d in self.defs.values() for w in set(words(d)))
        self.uses = {(r["key"], s["synset_id"]): (s["tagcount"], -s["sensenum"])
                     for r in read_jsonl(inventory) for s in r["senses"]}

    def weigh(self, pairs: list[tuple[str, float]]) -> dict[str, float]:
        out: dict[str, float] = defaultdict(float)
        for w, weight in pairs:
            out[w] += weight * math.log(len(self.defs) / (1 + self.df[w]))
        return out


def cosine(x: dict, y: dict) -> float:
    size = math.sqrt(sum(v * v for v in x.values()) * sum(v * v for v in y.values()))
    return sum(v * y.get(k, 0) for k, v in x.items()) / size if size else 0


def sense_words(lex: Lexicon, sense: dict, related: float, synonym: float) -> list:
    sid = sense["synset_id"]
    out = [(w, 1) for w in words(sense["definition"])]
    out += [(w, synonym) for name in lex.names[sid] for w in words(name)]
    if related:
        out += [(w, related) for o in lex.related[sid]
                for w in words(" ".join([lex.defs.get(o, ""), *lex.names[o]]))]
    return out


def by_overlap(lex: Lexicon, item: dict, setting: tuple) -> str | None:
    related, synonym, noun, use, whole, context = setting
    head = set(words(item["head"]))
    asked = [(w, 1) for w in words(item["gloss"]) + words(item["phrase"])]
    asked += [(w, context) for p in item["chain"] for w in words(p)]
    query = lex.weigh([p for p in asked if p[0] not in head])
    phrase = item["phrase"].lower()

    def value(sense: dict) -> float:
        said = [p for p in sense_words(lex, sense, related, synonym) if p[0] not in head]
        count = lex.uses.get((item["head"].lower(), sense["synset_id"]), (0, 0))[0]
        names = [n.lower() for n in lex.names[sense["synset_id"]]]
        return (cosine(query, lex.weigh(said)) + noun * (sense["pos"] == "n")
                + use * math.log1p(count)
                + whole * (phrase != item["head"].lower() and phrase in names))

    return max(item["candidates"], key=value)["synset_id"] if item["candidates"] else None


def most_common(lex: Lexicon, item: dict) -> str | None:
    def rank(sense: dict) -> tuple:
        return (sense["pos"] == "n",
                *lex.uses.get((item["head"].lower(), sense["synset_id"]), (0, -99)))
    return max(item["candidates"], key=rank)["synset_id"] if item["candidates"] else None


def main() -> None:
    items = {k: i for k, i in load_items().items() if i["part"] != "held_out"}
    a, b, c = (load_labels(x) for x in "abc")
    truth = {k: merge(a[k], b[k], c.get(k))["fit"] for k in items}
    lex = Lexicon(sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True), Path(sys.argv[2]),
                  {s["synset_id"] for i in items.values() for s in i["candidates"]})
    tried = [{k: by_overlap(lex, i, s) for k, i in items.items()} for s in GRID]
    best = max(range(len(GRID)), key=lambda n: sum(is_right(p, truth[k]) for k, p in tried[n].items()))
    print("best setting", GRID[best], "of", len(GRID))
    common = {k: most_common(lex, i) for k, i in items.items()}
    for name, picks in (("common", common), ("rules", tried[best])):
        write_jsonl(DATA / f"picks_{name}.jsonl",
                    [{"id": k, "synset_id": p} for k, p in picks.items()])


if __name__ == "__main__":
    main()
