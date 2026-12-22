"""Write each set's Inspect samples, with prompts built by the pinned harness.

  june     june_old.jsonl and june_cleaned.jsonl, one sample per judge call
  harvest  harvest_r1.jsonl, one sample per saved harvest edge

One pinned checkout per process, as in kappa_replay.py.
"""
from __future__ import annotations

import argparse
import json
import logging
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))  # cache_only, kappa_replay

import cache_only  # noqa: E402
import kappa_replay  # noqa: E402

log = logging.getLogger("export_samples")

LABEL = {0: "dead", 1: "live"}


def _sample(prompt: str, target: str, *, signature: str, topic, run: str, rep: int,
            frozen: bool, **extra) -> dict:
    return {"id": f"{rep}:{signature}", "input": prompt, "target": target,
            "metadata": {"chain_signature": signature, "topic": str(topic), "run": run,
                         "rep": rep, "frozen": frozen, **extra}}


def june_samples(jh, build_prompt, run: str, rows: list[dict],
                 frozen: set[str]) -> list[dict]:
    """Every call run_axis makes. The folds and examples do not depend on the
    verdicts, so a fixed answer walks the same calls as the saved run."""
    samples: list[dict] = []
    repeat = [0]

    def capture(few_shot, item):
        signature = item["chain_signature"]
        samples.append(_sample(
            build_prompt(few_shot, item), LABEL[int(item["y_live"])],
            signature=signature, topic=item["topic_synset_id"], run=run,
            rep=repeat[0], frozen=signature in frozen))
        return 0

    def end_repeat(partial):
        repeat[0] += 1

    jh.run_axis(rows, capture, "y_live", checkpoint_fn=end_repeat, **kappa_replay.HARNESS)
    return samples


def harvest_samples(chains: list[dict], saved: set[str], build_prompt,
                    few_shot: list[dict], gold: dict[str, int],
                    frozen: set[str]) -> list[dict]:
    """One sample per saved edge. A pair the judge saw as an example keeps no
    gold target, because the prompt shows its answer."""
    lost = saved - {c["chain_signature"] for c in chains}
    if lost:
        raise ValueError(f"saved edges with no chain in the corpus: {sorted(lost)[:5]}")
    shown = {ex["chain_signature"] for ex in few_shot}
    samples = []
    for chain in chains:
        signature = chain["chain_signature"]
        if signature not in saved:
            continue
        label = None if signature in shown else gold.get(signature)
        samples.append(_sample(
            build_prompt(few_shot, chain), "" if label is None else LABEL[label],
            signature=signature, topic=chain.get("topic_synset_id"), run="r1", rep=0,
            frozen=signature in frozen, few_shot=signature in shown))
    return samples


def write_samples(path, samples: list[dict]) -> None:
    if len({s["id"] for s in samples}) != len(samples):
        raise ValueError(f"repeated sample id in {path}")
    kappa_replay.write_jsonl(path, samples)


def june(args) -> None:
    jh, _, js2 = kappa_replay._load_modules(args.scripts)
    frozen = kappa_replay.frozen_signatures(args.frozen)
    for run in ("old", "cleaned"):
        rows = jh._load_rows("liveness", f"{args.data_dir}/gold_{run}.jsonl", args.data_dir)
        write_samples(Path(args.out) / f"june_{run}.jsonl",
                      june_samples(jh, js2.build_prompt, run, rows, frozen))


def harvest(args) -> None:
    """Rows, examples and filters as run_harvest_r1.py on the harness branch."""
    jh, _, js2 = kappa_replay._load_modules(args.scripts)
    import harvest_edges
    import judge_corpus

    def gold_rows(grading_dir):
        return jh._load_rows(
            "liveness", f"{grading_dir}/judgements_provisional.jsonl", grading_dir,
            args.quarantine, "2026-06-11", jh._default_frozen_eval(None, grading_dir))

    few_shot = jh.select_few_shot(gold_rows(args.grading_dir), k=6, seed=0,
                                  balance_key="y_live")
    chains = harvest_edges.load_corpus(
        [f"{args.corpus_dir}/chain-topics_{n}_v2.jsonl"
         for n in ("curated", "spike_r1", "spike_r2")])
    rows = judge_corpus.attach_chain_context(
        chains, chains, f"{args.grading_dir}/chain_glosses_provisional.jsonl")
    saved = {json.loads(line)["chain_signature"]
             for line in Path(args.edges).read_text().splitlines() if line.strip()}
    gold = {r["chain_signature"]: int(r["y_live"])
            for r in gold_rows(args.gold_grading_dir)}
    write_samples(Path(args.out) / "harvest_r1.jsonl",
                  harvest_samples(rows, saved, js2.build_prompt, few_shot, gold,
                                  kappa_replay.frozen_signatures(args.frozen)))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    for func, extra in ((june, ("data-dir",)),
                        (harvest, ("grading-dir", "corpus-dir", "edges", "quarantine",
                                   "gold-grading-dir"))):
        p = sub.add_parser(func.__name__)
        p.set_defaults(func=func)
        for flag in ("scripts", "frozen", "out", *extra):
            p.add_argument(f"--{flag}", required=True)
    args = parser.parse_args(argv)
    cache_only.block_network()
    Path(args.out).mkdir(parents=True, exist_ok=True)
    args.func(args)
    return 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.ERROR, format="%(levelname)s: %(message)s")
    raise SystemExit(main())
