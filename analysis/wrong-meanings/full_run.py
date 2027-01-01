"""Run the sense chooser over the whole chain stock through saved files.

Same prompts and batches as data-pipeline/scripts/sense_chooser.py. An agent on
the named model answers each prompt file and its raw reply is kept beside it.

  full_run.py STOCK DB DIR [OUT]

Each call reads every reply in DIR and prints the prompts still waiting for one.
Round 2 asks again for steps whose first answer was unusable. When nothing is
waiting, OUT gets the re-chosen chains. Safe to repeat after a stop.
"""
from __future__ import annotations

import json
import logging
import sqlite3
import sys
from pathlib import Path

from prepare import read_jsonl

import sense_chooser as sc  # noqa: E402  prepare puts data-pipeline/scripts on the path

log = logging.getLogger(__name__)
MODEL = "haiku"
ROUNDS = 2


def _read_reply(path: Path) -> list | None:
    if not path.exists():
        return None
    try:
        reply = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        reply = None
    if not isinstance(reply, list):
        log.warning("full_run: %s is not a JSON list, asking again", path.name)
        return None
    return reply


def advance(steps: list[dict], folder: Path,
            batch_chains: int = sc.BATCH_CHAINS) -> tuple[dict[str, str | None], list[str]]:
    """(answers so far by cache key, names of the prompts still to be answered)."""
    # The cache is rebuilt from the replies each time: batches are numbered from
    # an empty cache, so a half-filled one would shift them under saved replies.
    cache_path = folder / "answers.cache.jsonl"
    cache_path.unlink(missing_ok=True)
    cache: dict[str, str | None] = {}
    for turn in range(1, ROUNDS + 1):
        names: list[str] = []
        pending: list[str] = []

        def saved_reply(prompt: str) -> list:
            name = f"r{turn}_{len(names) + 1:03}"
            names.append(name)
            path = folder / f"{name}.txt"
            if path.exists() and path.read_text(encoding="utf-8") != prompt:
                raise SystemExit(f"{path} holds another prompt: use an empty folder")
            path.write_text(prompt, encoding="utf-8")
            reply = _read_reply(folder / f"{name}.reply.json")
            if reply is None:
                pending.append(name)
            return reply or []

        level = sc.log.level
        sc.log.setLevel(logging.ERROR)  # an unanswered batch would log every step
        try:
            cache = sc.ask(steps, cache_path, saved_reply, MODEL, batch_chains)
        finally:
            sc.log.setLevel(level)
        if pending or not names:
            return cache, pending
    return cache, []


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    stock, db, folder = Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3])
    folder.mkdir(parents=True, exist_ok=True)
    sc._get_lemmatiser()
    conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    steps = [s for r in read_jsonl(stock) for s in sc.steps_of(conn, r)]
    cache, pending = advance(steps, folder)
    print(len(steps), "steps,", len(cache), "distinct answers,", len(pending), "prompts waiting")
    print(*pending)
    if not pending and len(sys.argv) > 4:
        # Every answer is in the cache by now; a step still without one keeps its old pick.
        print(json.dumps(sc.run_file(conn, stock, Path(sys.argv[4]),
                                     folder / "answers.cache.jsonl", lambda _: [], MODEL)))


if __name__ == "__main__":
    main()
