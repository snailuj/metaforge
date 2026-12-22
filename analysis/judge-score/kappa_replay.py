"""Replay saved judge runs through the pinned harness, from saved responses only.

  june     the two 2026-06-22 runs, checked against their committed result JSON
  harvest  the 2026-07-10 harvest, a check that July prompts rebuild byte for byte
  july     the three runs behind 0.524 / 0.501 / 0.515
"""
from __future__ import annotations

import argparse
import json
import logging
import math
import sys
from pathlib import Path

import cache_only

log = logging.getLogger("kappa_replay")

HARNESS = {"k_shot": 6, "n_repeats": 5, "seed": 0}
OPENROUTER_MODEL = "anthropic/claude-sonnet-4.6"
# docs/inbox/2026-07-12-regrade-fold-kappa.md on the judge-harness branch.
REPORTED = {
    "pre-cutover": (0.524, 47, [[103, 7], [35, 45]]),
    "post-cutover": (0.501, 47, [[102, 8], [36, 44]]),
    "post-regrade": (0.515, 61, [[101, 9], [34, 46]]),
}


def matches_saved(result: dict, saved: dict, *, misses: int) -> bool:
    return (result["kappa"] is not None
            and math.isclose(result["kappa"], saved["kappa"], abs_tol=1e-9)
            and result["confusion"] == saved["confusion"]
            and misses == saved["n_abstain"])


def _load_modules(scripts: str):
    """The harness modules of ONE pinned checkout; one checkout per process."""
    sys.path.insert(0, scripts)
    import judge_harness
    import judge_llm
    import judge_stage2
    # A replay with misses would otherwise log one warning per missed item.
    logging.getLogger("judge_harness").setLevel(logging.ERROR)
    return judge_harness, judge_llm, judge_stage2


def _load_cache(judge_llm, paths: list[str]) -> dict:
    cache: dict = {}
    for path in paths:
        if not Path(path).is_file():
            raise FileNotFoundError(f"cache file not found: {path}")
        cache.update(judge_llm._load_cache(Path(path)))
    return cache


def _replay(mods, rows: list[dict], cache: dict, model: str):
    jh, judge_llm, js2 = mods
    judge = cache_only.CacheOnlyJudge(
        cache, key_fn=lambda prompt: judge_llm.cache_key(model, prompt),
        build_prompt=js2.build_prompt, parse_verdict=js2.parse_verdict)
    return jh.run_axis(rows, judge, "y_live", **HARNESS), judge


def june(args) -> int:
    mods = _load_modules(args.scripts)
    cache = _load_cache(mods[1], args.cache)
    failed = 0
    for name in ("old", "cleaned"):
        rows = mods[0]._load_rows(
            "liveness", f"{args.data_dir}/gold_{name}.jsonl", args.data_dir)
        result, judge = _replay(mods, rows, cache, "sonnet")
        saved = json.loads(Path(f"{args.data_dir}/result_{name}.json").read_text())
        ok = matches_saved(result, saved, misses=judge.misses)
        failed += not ok
        kappa = cache_only.reportable_kappa(
            result, misses=judge.misses, original_abstentions=saved["n_abstain"])
        print(f"FIGURE June {name}: kappa={kappa} saved={saved['kappa']} "
              f"hits={judge.hits} misses={judge.misses} "
              f"saved_abstentions={saved['n_abstain']} "
              f"{'REPRODUCED' if ok else 'DOES NOT MATCH'}")
    return 1 if failed else 0


def harvest(args) -> int:
    mods = _load_modules(args.scripts)
    jh, judge_llm, js2 = mods
    import harvest_edges
    import judge_corpus
    cache = _load_cache(judge_llm, args.cache)
    gold = jh._load_rows(
        "liveness", f"{args.grading_dir}/judgements_provisional.jsonl",
        args.grading_dir, args.quarantine, "2026-06-11",
        jh._default_frozen_eval(None, args.grading_dir))
    few_shot = jh.select_few_shot(gold, k=6, seed=0, balance_key="y_live")
    chains = harvest_edges.load_corpus(
        [f"{args.corpus_dir}/chain-topics_{n}_v2.jsonl"
         for n in ("curated", "spike_r1", "spike_r2")])
    rows = judge_corpus.attach_chain_context(
        chains, chains, f"{args.grading_dir}/chain_glosses_provisional.jsonl")
    saved = {}
    for line in Path(args.edges).read_text().splitlines():
        edge = json.loads(line)
        saved[edge["chain_signature"]] = edge["judge_verdict"]
    judge = cache_only.CacheOnlyJudge(
        cache, key_fn=lambda p: judge_llm.cache_key(OPENROUTER_MODEL, p),
        build_prompt=js2.build_prompt, parse_verdict=js2.parse_verdict)
    agree = 0
    for row in rows:
        if row["chain_signature"] not in saved:
            continue
        try:
            verdict = judge(few_shot, {**row, "y_live": 0})
        except cache_only.CacheMiss:
            continue
        agree += ("live" if verdict else "dead") == saved[row["chain_signature"]]
    ok = bool(saved) and agree == judge.hits == len(saved)
    print(f"CHECK July prompt rebuild (harvest): saved_edges={len(saved)} "
          f"hits={judge.hits} misses={judge.misses} same_verdict={agree} "
          f"{'OK' if ok else 'FAILED'}")
    return 0 if ok else 1


def july(args) -> int:
    mods = _load_modules(args.scripts)
    jh = mods[0]
    cache = _load_cache(mods[1], args.cache)
    scored: dict[str, dict] = {}
    for spec in args.variant:
        name, grading_dir = spec.split("=", 1)
        rows = jh._load_rows(
            "liveness", f"{grading_dir}/judgements_provisional.jsonl",
            grading_dir, args.quarantine, "2026-06-11",
            jh._default_frozen_eval(None, grading_dir))
        kappa_reported, topics, confusion = REPORTED[name]
        for model in (OPENROUTER_MODEL, "sonnet"):
            result, judge = _replay(mods, rows, cache, model)
            kappa = cache_only.reportable_kappa(result, misses=judge.misses)
            figure = (f"kappa={kappa:.3f}" if kappa is not None
                      else "kappa NOT REPRODUCIBLE")
            print(f"FIGURE July {name} model={model}: {figure} "
                  f"(reported {kappa_reported}) hits={judge.hits} "
                  f"misses={judge.misses}")
        scored[name] = judge.seen
        slots = [judge.gold_slots[0], judge.gold_slots[1]]
        same_shape = (result["n_topics"] == topics
                      and slots == [sum(confusion[0]), sum(confusion[1])])
        print(f"SHAPE July {name}: gold_rows={len(rows)} topics={result['n_topics']} "
              f"calls={judge.hits + judge.misses} distinct_pairs={len(judge.seen)} "
              f"gold_dead/live_calls={slots[0]}/{slots[1]} "
              f"matches_report={'yes' if same_shape else 'NO'}")
    first = next(iter(scored.values()))
    identical = all(s == first for s in scored.values())
    print(f"SHAPE July: scored pairs and their gold labels identical across "
          f"{', '.join(scored)}: {'yes' if identical else 'no'}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    for name, func, extra in (
            ("june", june, ("data-dir",)),
            ("harvest", harvest, ("grading-dir", "corpus-dir", "edges", "quarantine")),
            ("july", july, ("quarantine",))):
        p = sub.add_parser(name)
        p.set_defaults(func=func)
        p.add_argument("--scripts", required=True)
        p.add_argument("--cache", required=True, action="append")
        for flag in extra:
            p.add_argument(f"--{flag}", required=True)
        if name == "july":
            p.add_argument("--variant", required=True, action="append",
                           help="NAME=grading_dir, NAME one of " + ", ".join(REPORTED))
    args = parser.parse_args(argv)
    cache_only.block_network()
    return args.func(args)


if __name__ == "__main__":
    logging.basicConfig(level=logging.ERROR, format="%(levelname)s: %(message)s")
    raise SystemExit(main())
