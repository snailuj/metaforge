"""Stage 5: pick 60 pairs that neither the owner nor the judge has labelled.

Reads every input from a pinned commit with `git show`, so the pick can be
rebuilt byte for byte. Writes data/stage5_pairs.jsonl and
data/stage5_selection.json. Makes no network or model call.

    python analysis/judge-score/stage5/select_pairs.py
"""
from __future__ import annotations

import collections
import json
import logging
import subprocess
import sys
from pathlib import Path

import numpy as np

log = logging.getLogger("stage5.select")

HERE = Path(__file__).resolve().parent
DATA = HERE.parent / "data"

SEED = 20261222
N_PAIRS = 60
SOURCES = ("curated_v2", "spike_r1_v2", "spike_r2_v2")

# Same commits as analysis/judge-score/reproduce.sh (PAN, SAVED, COMPLETION,
# GOLD_AUC); each equals its branch tip on 2026-12-22 for these files.
PAN = "7669ae56595e6f00126737ceb6234d0e2d085d02"         # metaphor-graph/phrase-as-node
SAVED = "6b9992b26ae2289d32ae650602e61b377661089d"       # metaphor-graph/judge-harness
COMPLETION = "16c29be88c48a64933d0986cd622617d4acbdf75"  # metaphor-graph/completion-harness
GOLD = "76fe3eb36434752ecb2afdcc6ccd3028738666e7"        # grading-data

POOL_PATH = "data-pipeline/output/pan_migration/chain-topics_{}.jsonl"
JUDGE_FILES = [(SAVED, "data-pipeline/output/edge_harvest/edges_r1.jsonl"),
               (COMPLETION, "data-pipeline/output/edge_harvest/verdicts_r1b.jsonl")]
OWNER_FILES = [(GOLD, "data-pipeline/grading/judgements_provisional.jsonl"),
               (GOLD, "data-pipeline/grading/regrades_blind_provisional.jsonl")]
GLOSSES = (GOLD, "data-pipeline/grading/chain_glosses_provisional.jsonl")
GEOMETRY = (GOLD, "data-pipeline/grading/chain_geometry_provisional.jsonl")
SPIKE_EXAMPLES = (SAVED, "data-pipeline/scripts/spike_1b_gold_examples.json")

# Word pairs written into a prompt or rubric as worked examples. The judge's
# few-shot rows (run_harvest_r1.py line 57) come from the owner's gold, so the
# gold exclusion already covers them.
PROSE_EXAMPLES = {
    # grading-data liveness_judge_persona.md lines 59-64, calibration examples
    ("loneliness", "island"), ("feud", "fermentation"), ("certainty", "bedrock"),
    ("discontent", "hunger"), ("longing", "need"), ("anger", "fire"),
    # judge-harness judge_stage2.py line 53, the DEAD definition
    ("time", "money"),
    # judge-harness run_chain_spike.py line 97, the chain prompt
    ("anger", "fermentation"),
}

# Stage 4 families (SPEC4.md) and what each needs.
FAMILIES = ("Path-Geometry", "Taxonomy-Distance", "Word-Frequency", "Cascade-Baseline")

POS_WORD = {"n": "noun", "v": "verb", "a": "adjective", "s": "adjective", "r": "adverb"}


def git_show(commit: str, path: str) -> str:
    out = subprocess.run(["git", "-C", str(HERE), "show", f"{commit}:{path}"],
                         capture_output=True, text=True)
    if out.returncode != 0:
        raise RuntimeError(f"git show {commit[:8]}:{path} failed: {out.stderr.strip()}")
    return out.stdout


def jsonl(commit: str, path: str) -> list[dict]:
    rows = [json.loads(line) for line in git_show(commit, path).splitlines() if line.strip()]
    log.info("read %d rows from %s:%s", len(rows), commit[:8], path)
    return rows


def eligible(pool, labelled_sigs, labelled_pairs, example_pairs):
    """Rows of `pool` ((source, row) tuples) that pass every exclusion, and the
    count each exclusion removed, applied in the order listed."""
    counts = collections.Counter()
    keep = []
    for src, row in pool:
        words = (row["topic"].lower(), row["vehicle"].lower())
        if row["chain_signature"] in labelled_sigs:
            counts["labelled"] += 1
        elif row["topic_synset_id"] is None or row["vehicle_synset_id"] is None:
            # A word outside the word list has no id, so no pair check is possible.
            counts["no_word_id"] += 1
        elif (row["topic_synset_id"], row["vehicle_synset_id"]) in labelled_pairs:
            counts["same_pair_as_labelled"] += 1
        elif words in example_pairs:
            counts["in_example_block"] += 1
        else:
            keep.append((src, row))
    counts["eligible"] = len(keep)
    return keep, dict(counts)


def quotas(counts: dict, n: int) -> dict:
    """Largest-remainder split of n in proportion to counts. An exact tie in
    remainders goes to the larger source, then to SOURCES order."""
    total = sum(counts.values())
    exact = {s: n * counts[s] / total for s in SOURCES}
    out = {s: int(exact[s]) for s in SOURCES}
    order = sorted(SOURCES, key=lambda s: (-(n * counts[s] % total), -counts[s], SOURCES.index(s)))
    for s in order[: n - sum(out.values())]:
        out[s] += 1
    return out


def pick(rows, quota: dict, seed: int):
    """One chain per topic. Sources in SOURCES order; within a source, topics
    in a seeded random order, skipping any topic id or topic word already
    taken; then one chain of that topic, seeded."""
    rng = np.random.default_rng(seed)
    by_source = collections.defaultdict(lambda: collections.defaultdict(list))
    for src, row in rows:
        by_source[src][row["topic_synset_id"]].append(row)
    used_ids, used_words, picked = set(), set(), []
    for src in SOURCES:
        topics = sorted(by_source[src])
        taken = 0
        for i in rng.permutation(len(topics)):
            if taken == quota.get(src, 0):
                break
            tid = topics[i]
            chains = sorted(by_source[src][tid], key=lambda r: r["chain_signature"])
            word = chains[0]["topic"].lower()
            if tid in used_ids or word in used_words:
                continue
            row = chains[int(rng.integers(len(chains)))]
            used_ids.add(tid)
            used_words.add(word)
            picked.append((src, row))
            taken += 1
        if taken < quota.get(src, 0):
            raise ValueError(f"{src}: quota {quota[src]} but only {taken} free topics")
        log.info("picked %d from %s (%d topics eligible)", taken, src, len(topics))
    return picked


def _word(word, synset_id, glosses):
    g = glosses.get(str(synset_id)) or {}
    return {"word": word, "id": str(synset_id),
            "kind": POS_WORD.get(g.get("pos") or "", None), "meaning": g.get("definition")}


def to_record(src, row, glosses, geometry_sigs):
    """What the grading tool showed for one chain (endpoint words with their
    kind and meaning, the path with each step's meaning), plus ids, the source
    file and which Stage 4 families can score it without the server database."""
    sig = row["chain_signature"]
    chain = [{"phrase": s["phrase"], "head": s.get("head"), "id": s.get("synset_id"),
              "meaning": (glosses.get(str(s.get("synset_id"))) or {}).get("definition")}
             for s in row["chain"]]
    return {
        "pair_id": "p" + sig[:10],
        "chain_signature": sig,
        "source": src,
        "topic": _word(row["topic"], row["topic_synset_id"], glosses),
        "vehicle": _word(row["vehicle"], row["vehicle_synset_id"], glosses),
        "chain": chain,
        "families": {
            "Path-Geometry": sig in geometry_sigs,
            # Needs each id matched to WordNet 3.0; no committed id map exists.
            "Taxonomy-Distance": None,
            # Needs only the two words, but the wordfreq word list is not checked.
            "Word-Frequency": None,
            # The 15 cascade features come from the server's lexicon_v2.db.
            "Cascade-Baseline": False,
        },
    }


def _example_pairs():
    spike = json.loads(git_show(*SPIKE_EXAMPLES))
    pairs = set(PROSE_EXAMPLES)
    for t in spike["topics"]:
        for block in ("apt", "inapt"):
            b = t[block]
            for m in b.get("metaphors") or b.get("inapt_metaphors") or []:
                pairs.add((b["topic"].lower(), m["vehicle"].lower()))
    return pairs


def _labels():
    """Judge and owner rows: their signatures and their (topic id, vehicle id) pairs."""
    judge = [r for f in JUDGE_FILES for r in jsonl(*f)]
    owner = [r for f in OWNER_FILES for r in jsonl(*f)]
    pairs = {(str(r["topic_synset_id"]), str(r["vehicle_synset_id"])) for r in judge + owner
             if r.get("topic_synset_id") is not None and r.get("vehicle_synset_id") is not None}
    return judge, owner, pairs


def _label_counts(pool, judge, owner):
    judge_sigs = {r["chain_signature"] for r in judge}
    owner_sigs = {r["chain_signature"] for r in owner}
    pool_sigs = {r["chain_signature"] for _, r in pool}
    return {
        "pool_rows": len(pool),
        "pool_rows_by_source": dict(collections.Counter(s for s, _ in pool)),
        "judge_signatures": len(judge_sigs), "judge_signatures_in_pool": len(judge_sigs & pool_sigs),
        "owner_rows": len(owner), "owner_signatures": len(owner_sigs),
        "owner_signatures_in_pool": len(owner_sigs & pool_sigs),
        "labelled_by_both_in_pool": len(judge_sigs & owner_sigs & pool_sigs),
        "labelled_by_either_in_pool": len((judge_sigs | owner_sigs) & pool_sigs),
    }


def _missing_meanings(records):
    ends = sum(r["topic"]["meaning"] is None or r["vehicle"]["meaning"] is None for r in records)
    steps = sum(s["meaning"] is None for r in records for s in r["chain"])
    return {"topic_or_vehicle": ends, "steps": steps}


def build():
    """Return (pairs JSONL text, selection summary dict). Pure given the commits."""
    pool = [(src, r) for src in SOURCES for r in jsonl(PAN, POOL_PATH.format(src))]
    judge, owner, labelled_pairs = _labels()
    labelled = {r["chain_signature"] for r in judge + owner}
    examples = _example_pairs()

    unlabelled = collections.Counter(s for s, r in pool if r["chain_signature"] not in labelled)
    rows, exclusions = eligible(pool, labelled, labelled_pairs, examples)
    quota = quotas(dict(unlabelled), N_PAIRS)
    picked = pick(rows, quota, SEED)

    glosses = {g["synset_id"]: g for g in jsonl(*GLOSSES)}
    geometry = {g["chain_signature"] for g in jsonl(*GEOMETRY)}
    records = [to_record(s, r, glosses, geometry) for s, r in picked]
    text = "".join(json.dumps(r, ensure_ascii=False, sort_keys=True) + "\n" for r in records)

    topics = collections.defaultdict(set)
    for src, r in rows:
        topics[src].add(r["topic_synset_id"])
    summary = {
        "seed": SEED, "n_pairs": N_PAIRS,
        "commits": {"pool": PAN, "judge_edges": SAVED, "judge_verdicts_r1b": COMPLETION, "owner": GOLD},
        **_label_counts(pool, judge, owner),
        "unlabelled_by_source": dict(unlabelled), "unlabelled": sum(unlabelled.values()),
        "exclusions": exclusions,
        "eligible_by_source": dict(collections.Counter(s for s, _ in rows)),
        "eligible_topics_by_source": {s: len(topics[s]) for s in SOURCES},
        "example_pairs": sorted(map(list, examples)),
        "quota": quota,
        "picked_by_source": dict(collections.Counter(r["source"] for r in records)),
        "missing_meanings": _missing_meanings(records),
    }
    return text, summary


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(name)s %(message)s")
    text, summary = build()
    (DATA / "stage5_pairs.jsonl").write_text(text)
    (DATA / "stage5_selection.json").write_text(json.dumps(summary, indent=2, sort_keys=True) + "\n")
    log.info("wrote %d pairs; summary %s", text.count("\n"), json.dumps(summary["quota"]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
