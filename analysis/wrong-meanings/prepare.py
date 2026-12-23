"""Build the split and the blind label items for the wrong-meanings run.

Reads the chain stock, the owner's grades and a sqlite copy of the public
lexicon (synsets and lemmas). Writes:
  data/split.json    topic -> held_out | work, and the sampled chain per topic
  data/items.jsonl   one row per pick: context, shuffled candidate senses
  data/today.jsonl   the snapper's pick per item, kept apart so items stay blind

Deterministic: every choice is a salted hash, so a re-run writes the same bytes.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sqlite3
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent.parent / "data-pipeline" / "scripts"))
from metaphor_graph import _lemma_variants  # noqa: E402

SALT = "wrong-meanings-2026-12-22"
N_HELD_OUT = 120
N_WORK = 80
JULY_BATCH = "2026-07-12-r4"
PARTS = ("held_out", "work", "july")


def h(*parts: str) -> str:
    return hashlib.sha256(":".join((SALT, *parts)).encode()).hexdigest()


def read_jsonl(path: Path) -> list[dict]:
    with open(path, encoding="utf-8") as fh:
        return [json.loads(line) for line in fh if line.strip()]


def senses_of(conn: sqlite3.Connection, word: str) -> list[tuple]:
    return conn.execute(
        "SELECT DISTINCT s.synset_id, s.pos, s.definition FROM lemmas l "
        "JOIN synsets s ON s.synset_id = l.synset_id WHERE LOWER(l.lemma) = ?",
        (word.strip().lower(),),
    ).fetchall()


def candidates(conn: sqlite3.Connection, phrase: str, head: str, pick: str | None) -> list[dict]:
    """Every sense of the phrase and its head, any part of speech."""
    found: dict[str, tuple] = {}
    for word in (phrase, head):
        rows = senses_of(conn, word)
        for variant in _lemma_variants(word.strip().lower()):
            if rows:
                break
            rows = senses_of(conn, variant)
        found.update({r[0]: r for r in rows})
    if pick and pick not in found:
        row = conn.execute(
            "SELECT synset_id, pos, definition FROM synsets WHERE synset_id = ?", (pick,)
        ).fetchone()
        if row:
            found[pick] = row
    return [{"synset_id": s, "pos": p, "definition": d} for s, p, d in found.values()]


def split_topics(stock: list[dict], graded: list[dict]) -> tuple[dict, list[str]]:
    """Chains by topic, and the topics the owner never graded in hash order."""
    by_topic: dict[str, list[dict]] = {}
    for rec in stock:
        by_topic.setdefault(rec["topic_synset_id"], []).append(rec)
    ids = {j["topic_synset_id"] for j in graded}
    names = {j["topic"] for j in graded}
    fresh = [t for t, recs in by_topic.items() if t not in ids and recs[0]["topic"] not in names]
    return by_topic, sorted(fresh, key=lambda t: h("topic", t))


def items_of(conn: sqlite3.Connection, part: str, rec: dict) -> list[tuple[dict, str | None]]:
    """(blind item, the snapper's pick) for every step after the topic."""
    out = []
    steps = rec["chain"]
    for i, step in enumerate(steps[1:], start=1):
        item_id = h("item", rec["chain_signature"], str(i))[:12]
        found = candidates(conn, step["phrase"], step["head"], step["synset_id"])
        out.append(({
            "id": item_id, "part": part, "topic_synset_id": rec["topic_synset_id"],
            "chain_signature": rec["chain_signature"], "step": i,
            "chain": [s["phrase"] for s in steps],
            "phrase": step["phrase"], "head": step["head"], "gloss": step["gloss"],
            "candidates": sorted(found, key=lambda c: h("order", item_id, c["synset_id"])),
        }, step["synset_id"]))
    return out


def write_jsonl(path: Path, rows: list[dict]) -> None:
    with open(path, "w", encoding="utf-8") as fh:
        fh.writelines(json.dumps(r, ensure_ascii=False) + "\n" for r in rows)


def choose_chains(stock: list[dict], by_topic: dict, held: list[str], work: list[str],
                  walk: list[dict]) -> list[tuple[str, dict]]:
    """One hash-drawn chain per fresh topic, plus the owner's July chains."""
    def draw(topic: str) -> dict:
        return min(by_topic[topic], key=lambda r: h("chain", r["chain_signature"]))

    july = {w["chain_signature"] for w in walk if w["batch"] == JULY_BATCH}
    return ([("held_out", draw(t)) for t in held] + [("work", draw(t)) for t in work[:N_WORK]]
            + [("july", r) for r in stock if r["chain_signature"] in july])


def summary(items: list[dict]) -> dict:
    return {"picks": {p: sum(i["part"] == p for i in items) for p in PARTS},
            "no_candidates": sum(not i["candidates"] for i in items),
            "multi_word": sum(i["phrase"].lower() != i["head"].lower() for i in items)}


def parse_args() -> argparse.Namespace:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--stock", type=Path, required=True)
    ap.add_argument("--judgements", type=Path, required=True)
    ap.add_argument("--walk", type=Path, required=True)
    ap.add_argument("--db", type=Path, required=True)
    ap.add_argument("--out", type=Path, default=HERE / "data")
    return ap.parse_args()


def main() -> None:
    args = parse_args()
    stock = read_jsonl(args.stock)
    by_topic, fresh = split_topics(stock, read_jsonl(args.judgements))
    held, work = fresh[:N_HELD_OUT], fresh[N_HELD_OUT:]
    chosen = choose_chains(stock, by_topic, held, work, read_jsonl(args.walk))

    conn = sqlite3.connect(f"file:{args.db}?mode=ro", uri=True)
    pairs = [pair for part, rec in chosen for pair in items_of(conn, part, rec)]
    items = [item for item, _ in pairs]

    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "split.json").write_text(json.dumps({
        "salt": SALT, "held_out": held, "work": work,
        "graded_topics_kept_as_work": sorted(set(by_topic) - set(fresh)),
        "chains": {p: [r["chain_signature"] for q, r in chosen if q == p] for p in PARTS},
    }, indent=1) + "\n")
    write_jsonl(args.out / "items.jsonl", items)
    write_jsonl(args.out / "today.jsonl", [{"id": i["id"], "synset_id": pick} for i, pick in pairs])
    print(json.dumps({"fresh_topics": len(fresh), **summary(items)}))


if __name__ == "__main__":
    main()
