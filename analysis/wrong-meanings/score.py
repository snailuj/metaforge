"""Score a set of picks against the labels, before and after, with intervals.

  score.py PICKS_NAME PART...    e.g. score.py held_out held_out
  score.py owner                 picks_owner.jsonl against the senses the owner named

Prints JSON: rates and 95% topic-bootstrap intervals, agreement between the two
first labellers, why today's picks are wrong, and the same rates judged by each
labeller alone.
"""
from __future__ import annotations

import json
import random
import sys
from collections import Counter

from labels import DATA, is_right, kappa, load_items, load_labels, merge
from prepare import read_jsonl

SEED = 20261222


def rates(rows: list[dict]) -> dict[str, float]:
    chains: dict[str, list[dict]] = {}
    for r in rows:
        chains.setdefault(r["topic"], []).append(r)
    right = [r for r in rows if r["before"]]
    out = {}
    for when in ("before", "after"):
        out[f"picks_{when}"] = sum(not r[when] for r in rows) / len(rows)
        bad = sum(any(not r[when] for r in c) for c in chains.values())
        out[f"chains_{when}"] = bad / len(chains)
    out["picks_drop"] = out["picks_before"] - out["picks_after"]
    out["chains_drop"] = out["chains_before"] - out["chains_after"]
    out["kept_right"] = sum(r["after"] for r in right) / len(right) if right else 1.0
    return out


def paired_bootstrap(rows: list[dict], n: int = 10_000) -> dict[str, list[float]]:
    """95% percentile intervals. Whole topics are drawn, and before and after
    share each draw."""
    by_topic: dict[str, list[dict]] = {}
    for r in rows:
        by_topic.setdefault(r["topic"], []).append(r)
    topics = sorted(by_topic)
    rng = random.Random(SEED)
    draws: dict[str, list[float]] = {}
    for _ in range(n):
        sample = [{**r, "topic": k} for k, t in enumerate(rng.choices(topics, k=len(topics)))
                  for r in by_topic[t]]
        for name, value in rates(sample).items():
            draws.setdefault(name, []).append(value)
    cut = int(n * 0.025), int(n * 0.975)
    return {name: [sorted(v)[k] for k in cut] for name, v in draws.items()}


def compare(items: dict, truth: dict, today: dict, picks: dict) -> list[dict]:
    return [{"topic": i["topic_synset_id"], "before": is_right(today[k], truth[k]["fit"]),
             "after": is_right(picks[k], truth[k]["fit"])} for k, i in items.items()]


def causes(items: dict, truth: dict, today: dict, a: dict, b: dict) -> dict:
    """Why today's wrong picks are wrong, and how far the first two labellers agree on it."""
    wrong = [k for k in items if not is_right(today[k], truth[k]["fit"])]
    multi = [k for k in wrong if items[k]["phrase"].lower() != items[k]["head"].lower()]
    fits = Counter(("phrase" if k in multi else "word", bool(truth[k]["fit"])) for k in wrong)
    return {
        "wrong": len(wrong),
        "one_word": {"a_sense_fits": fits["word", True], "none_fits": fits["word", False]},
        "phrase": {"a_sense_fits": fits["phrase", True], "none_fits": fits["phrase", False]},
        "phrase_modifier": dict(Counter(truth[k]["modifier"] for k in multi)),
        "phrase_modifier_a": dict(Counter(a[k]["modifier"] for k in multi)),
        "phrase_modifier_b": dict(Counter(b[k]["modifier"] for k in multi)),
        "kappa_modifier": kappa([a[k]["modifier"] for k in multi], [b[k]["modifier"] for k in multi]),
        "kappa_any_sense_fits": kappa([bool(a[k]["fit"]) for k in wrong],
                                      [bool(b[k]["fit"]) for k in wrong]),
    }


def report(name: str, parts: list[str]) -> dict:
    items = {k: i for k, i in load_items().items() if i["part"] in parts}
    a, b, c = (load_labels(x) for x in "abc")
    truth = {k: merge(a[k], b[k], c.get(k)) for k in items}
    today = {r["id"]: r["synset_id"] for r in read_jsonl(DATA / "today.jsonl")}
    picks = {r["id"]: r["synset_id"] for r in read_jsonl(DATA / f"picks_{name}.jsonl")}
    rows = compare(items, truth, today, picks)
    pairs = Counter((r["before"], r["after"]) for r in rows)
    return {
        "topics": len({r["topic"] for r in rows}), "picks": len(rows),
        "counts": {"right_both": pairs[True, True], "fixed": pairs[False, True],
                   "broken": pairs[True, False], "wrong_both": pairs[False, False]},
        "rates": rates(rows), "intervals": paired_bootstrap(rows),
        "agreement": {
            "kappa_today_right": kappa(*([is_right(today[k], x[k]["fit"]) for k in items]
                                         for x in (a, b))),
            "sent_to_third_label": sum(a[k]["fit"] != b[k]["fit"] for k in items)},
        "causes": causes(items, truth, today, a, b),
        "judged_by_a_alone": rates(compare(items, a, today, picks)),
        "judged_by_b_alone": rates(compare(items, b, today, picks)),
    }


def owner_report() -> dict:
    checks = read_jsonl(DATA / "owner_checks.jsonl")
    picks = {(r["chain_signature"], r["step"]): r["synset_id"]
             for r in read_jsonl(DATA / "picks_owner.jsonl")}
    rows = [{"topic": r["record"]["topic"], "before": r["today"] == r["want"],
             "after": picks[r["chain_signature"], len(r["record"]["chain"]) - 1] == r["want"]}
            for r in checks]
    pairs = Counter((r["before"], r["after"]) for r in rows)
    return {"words": len(rows), "topics": len({r["topic"] for r in rows}),
            "counts": {"right_both": pairs[True, True], "fixed": pairs[False, True],
                       "broken": pairs[True, False], "wrong_both": pairs[False, False]},
            "rates": rates(rows), "intervals": paired_bootstrap(rows)}


def main() -> None:
    result = owner_report() if sys.argv[1:] == ["owner"] else report(sys.argv[1], sys.argv[2:])
    print(json.dumps(result, indent=1))


if __name__ == "__main__":
    main()
