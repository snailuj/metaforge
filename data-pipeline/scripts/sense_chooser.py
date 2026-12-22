"""Choose the dictionary sense of every chain step with a small model.

The gloss-matching snapper compares word vectors, and picks a wrong sense on
many steps although the right one is usually on the list. Here a model reads the
whole phrase, its gloss and the chain, and picks one listed sense or none. "None"
makes the step a phrase node (vec:). Measured in docs/runs/2026-12-22-wrong-meanings.

The model's answer is only a list position. A missing or invalid answer keeps the
old pick and is logged. The topic step is never touched.

Usage:
    python sense_chooser.py --db lexicon_v2.db --in chains.jsonl --out chosen.jsonl

Answers are appended to a cache beside the output after every batch, so a stopped
run resumes without asking again. The output is written once, at the end.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import logging
import os
import sqlite3
import sys
import time
from pathlib import Path
from typing import Callable

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "grading_sidecar"))
from metaphor_graph import _get_lemmatiser, _lemma_variants  # noqa: E402
from models import vec_ref  # noqa: E402

log = logging.getLogger(__name__)

BATCH_CHAINS = 25
PROMPT = """You choose dictionary senses. Each numbered step below is one link in a chain of ideas that runs from a topic to an image. You get the chain with the step in [brackets], the step's phrase and head word, a gloss saying what the writer meant, and a numbered list of dictionary senses.

For each step choose the one sense that says what the head word means in this phrase.
- Read the whole phrase and the gloss. The extra words often decide the sense: a "buried wound" is an old hurt, not cut skin.
- The gloss decides between a literal and a figurative sense.
- Prefer a noun sense. Take a verb or adjective sense only when no noun sense says the same thing.
- A broader sense that covers the gloss is fine. A sense from a special field the gloss does not mention is not.
- When two senses are close, take the one that names the same kind of thing as the gloss: an act, an object, a state or a property.
- Answer 0 only when every listed sense means something else. If a sense says the same in plainer or wider words, choose it.

Reply with only a JSON list holding one object per step, in order: [{"step": 1, "sense": 2}, {"step": 2, "sense": 0}]
"""


def _senses(conn: sqlite3.Connection, word: str) -> list[dict]:
    """`word` must be lower case, as every stored lemma is; LOWER() would skip the index."""
    rows = conn.execute(
        "SELECT DISTINCT s.synset_id, s.pos, s.definition FROM lemmas l "
        "JOIN synsets s ON s.synset_id = l.synset_id WHERE l.lemma = ? "
        "ORDER BY s.pos != 'n', CAST(s.synset_id AS INTEGER)", (word,)).fetchall()
    return [{"synset_id": s, "pos": p, "definition": d} for s, p, d in rows]


def offered_senses(conn: sqlite3.Connection, phrase: str, head: str) -> list[dict]:
    """Senses of the phrase itself, then of its head word. A word with no entry
    falls back to its base form."""
    found: dict[str, dict] = {}
    for word in dict.fromkeys(w.strip().lower() for w in (phrase, head)):
        rows = _senses(conn, word)
        for variant in _lemma_variants(word) if not rows else ():
            rows = _senses(conn, variant)
            if rows:
                break
        for row in rows:
            found.setdefault(row["synset_id"], row)
    return list(found.values())


def steps_of(conn: sqlite3.Connection, record: dict) -> list[dict]:
    """The choosable steps of one chain: glossed, and after the topic."""
    chain = record["chain"]
    phrases = [s["phrase"] for s in chain]
    return [{"index": i, "phrase": s["phrase"], "head": s["head"], "gloss": s["gloss"],
             "chain": phrases, "senses": offered_senses(conn, s["phrase"], s["head"])}
            for i, s in enumerate(chain) if i > 0 and s.get("gloss")]


def build_prompt(steps: list[dict]) -> str:
    blocks = [PROMPT]
    for n, step in enumerate(steps, start=1):
        chain = " > ".join(f"[{p}]" if i == step["index"] else p
                           for i, p in enumerate(step["chain"]))
        lines = [f"Step {n}: {step['phrase']} (head word: {step['head']})",
                 f"chain: {chain}", f"gloss: {step['gloss']}"]
        lines += [f"  {k}. ({s['pos']}) {s['definition']}"
                  for k, s in enumerate(step["senses"], start=1)]
        blocks.append("\n".join(lines))
    return "\n\n".join(blocks) + "\n"


def parse_reply(reply: list, steps: list[dict]) -> dict[int, str | None]:
    """{position in `steps`: chosen synset id, or None for "no sense fits"}.

    A position missing from the result had no usable answer.
    """
    answers: dict[int, object] = {}
    repeated = set()
    for row in reply:
        if isinstance(row, dict) and type(row.get("step")) is int:
            if row["step"] in answers:
                repeated.add(row["step"])
            answers[row["step"]] = row.get("sense")
    chosen: dict[int, str | None] = {}
    for n, step in enumerate(steps, start=1):
        sense = answers.get(n)
        if n in repeated or type(sense) is not int or not 0 <= sense <= len(step["senses"]):
            log.warning("sense_chooser: no usable answer for %r (got %r), keeping the old pick",
                        step["phrase"], sense)
            continue
        chosen[n - 1] = step["senses"][sense - 1]["synset_id"] if sense else None
    return chosen


def _set_sense(step: dict, sid: str | None) -> None:
    step["synset_id"] = sid
    step["node_ref"] = f"syn:{sid}" if sid else f"vec:{vec_ref(step['phrase'])}"
    ticks = [a for a in step.get("apt_senses") or [] if a["source"] == "operator"]
    step["apt_senses"] = ([{"synset_id": sid, "source": "intended"}] if sid else []) + ticks


def apply_choices(record: dict, choices: dict[int, str | None]) -> dict:
    """A chain.v2 copy of `record` with the chosen senses, by chain index."""
    chain = [dict(s) for s in record["chain"]]
    topic_sid = chain[0].get("synset_id")
    for i, step in enumerate(chain):
        sid = choices.get(i, step.get("synset_id")) if i else topic_sid
        if i == len(chain) - 1 and sid and sid == topic_sid:
            log.warning("sense_chooser: %r would share the topic's sense, keeping the old pick",
                        step["phrase"])
            sid = step.get("synset_id")
        _set_sense(step, sid)
    return {**record, "schema_version": "chain.v2", "chain": chain,
            "topic_node_ref": chain[0]["node_ref"],
            "vehicle_synset_id": chain[-1]["synset_id"], "vehicle_node_ref": chain[-1]["node_ref"]}


def _key(step: dict, model: str) -> str:
    """Cache key: changes with anything the model would see."""
    return hashlib.sha256(f"{model}\n{build_prompt([step])}".encode()).hexdigest()


def _load_cache(path: Path) -> dict[str, str | None]:
    """Saved answers. A line cut short by a stopped run is dropped and asked again."""
    if not path.exists():
        return {}
    text = path.read_text(encoding="utf-8")
    if text and not text.endswith("\n"):
        with open(path, "a", encoding="utf-8") as fh:
            fh.write("\n")
    cache = {}
    for line in text.splitlines():
        try:
            row = json.loads(line)
            cache[row["key"]] = row["synset_id"]
        except (json.JSONDecodeError, KeyError, TypeError):
            log.warning("sense_chooser: dropping an unreadable cache line in %s", path)
    return cache


def _read_jsonl(path: Path) -> list[dict]:
    with open(path, encoding="utf-8") as fh:
        return [json.loads(line) for line in fh if line.strip()]


def ask(steps: list[dict], cache_path: Path, model_fn: Callable[[str], list], model: str,
        batch_chains: int = BATCH_CHAINS) -> dict[str, str | None]:
    """Answers by cache key, asking only for steps the cache does not hold."""
    cache = _load_cache(cache_path)
    todo: dict[tuple, dict[str, dict]] = {}
    for step in steps:
        key = _key(step, model)
        if step["senses"] and key not in cache:
            todo.setdefault(tuple(step["chain"]), {})[key] = step
    chains = list(todo.values())
    for start in range(0, len(chains), batch_chains):
        batch = {k: s for chain in chains[start:start + batch_chains] for k, s in chain.items()}
        t0 = time.monotonic()
        chosen = parse_reply(model_fn(build_prompt(list(batch.values()))), list(batch.values()))
        keys = list(batch)
        with open(cache_path, "a", encoding="utf-8") as fh:
            for k, sid in chosen.items():
                cache[keys[k]] = sid
                fh.write(json.dumps({"key": keys[k], "synset_id": sid}) + "\n")
        log.info("sense_chooser: chains %d-%d of %d, %d of %d steps answered, %.1fs", start + 1,
                 min(start + batch_chains, len(chains)), len(chains), len(chosen), len(batch),
                 time.monotonic() - t0)
    return cache


def run_file(conn: sqlite3.Connection, src: Path, out: Path, cache_path: Path,
             model_fn: Callable[[str], list], model: str,
             batch_chains: int = BATCH_CHAINS) -> dict:
    """Choose senses for every chain in `src` and write `out` atomically."""
    records = _read_jsonl(src)
    steps = [steps_of(conn, r) for r in records]
    cache = ask([s for chain in steps for s in chain], cache_path, model_fn, model, batch_chains)
    counts = {"chains": len(records), "steps": 0, "changed": 0, "phrase_nodes": 0,
              "kept_old_pick": 0, "no_listed_sense": 0}
    tmp = out.with_suffix(out.suffix + ".tmp")
    with open(tmp, "w", encoding="utf-8") as fh:
        for record, chain_steps in zip(records, steps, strict=True):
            keys = {s["index"]: _key(s, model) for s in chain_steps}
            choices = {i: cache[k] for i, k in keys.items() if k in cache}
            new = apply_choices(record, choices)
            taken = sum(new["chain"][i]["synset_id"] == sid for i, sid in choices.items())
            unlisted = sum(not s["senses"] for s in chain_steps)
            counts["steps"] += len(chain_steps)
            counts["no_listed_sense"] += unlisted
            counts["kept_old_pick"] += len(chain_steps) - taken - unlisted
            pairs = list(zip(record["chain"], new["chain"], strict=True))[1:]
            counts["changed"] += sum(a.get("synset_id") != b["synset_id"] for a, b in pairs)
            counts["phrase_nodes"] += sum(b["synset_id"] is None for _, b in pairs)
            fh.write(json.dumps(new, ensure_ascii=False) + "\n")
    os.replace(tmp, out)
    log.info("sense_chooser: %s", counts)
    return counts


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--db", required=True)
    ap.add_argument("--in", dest="src", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--model", default="haiku")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent / "lib"))
    from claude_client import prompt_json

    _get_lemmatiser()  # stop here if WordNet is missing: plurals would lose their senses unseen
    conn = sqlite3.connect(f"file:{args.db}?mode=ro", uri=True)
    counts = run_file(conn, args.src, args.out, args.out.with_suffix(".cache.jsonl"),
                      lambda p: prompt_json(p, model=args.model, expect=list), args.model)
    print(json.dumps(counts))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
