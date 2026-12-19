"""Directly verify centroid coverage per chain against the DB.

The headline worry: max_hop_cos AUC=0.674 may be an artifact of WHICH chains
have complete centroid coverage. A chain with a missing intermediate centroid
silently drops that hop (see _hop_distances), so its max_hop is computed over
a DIFFERENT (smaller) hop set. If complete-coverage chains skew live/dead,
the signal could be coverage leaking through.
"""

import glob
import json
import sqlite3
import sys
from collections import defaultdict
from itertools import combinations
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from evaluate_cascade import _centroid  # noqa: E402
import grading_io  # noqa: E402

_MAIN = Path(__file__).resolve().parents[4]
DB = str(_MAIN / "data-pipeline" / "output" / "lexicon_v2.db")
CHAINS = sorted(glob.glob(str(_MAIN / "data-pipeline" / "grading" / "*chains*.jsonl")))


def index_chains(paths):
    by_sig = {}
    for p in paths:
        with open(p) as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    c = json.loads(line)
                except json.JSONDecodeError:
                    continue
                sig = c.get("chain_signature")
                if sig and sig not in by_sig and c.get("chain"):
                    by_sig[sig] = c
    return by_sig


conn = sqlite3.connect(DB)
by_sig = index_chains(CHAINS)
pairs = grading_io.usable_pairs(grading_io.DEFAULT_VERDICTS_PATH)
matched = [(p, by_sig[p["chain_signature"]]) for p in pairs
           if p["chain_signature"] in by_sig]

rows = []
for pair, chain in matched:
    ns = [s.get("synset_id") for s in chain["chain"] if s.get("synset_id")]
    n_nodes = len(ns)
    have = [_centroid(conn, n) is not None for n in ns]
    n_missing = sum(not h for h in have)
    intended_hops = max(0, n_nodes - 1)
    # usable hops = consecutive pairs both present
    usable = sum(1 for a, b in zip(have, have[1:]) if a and b)
    rows.append({
        "y": pair["y"],
        "topic": pair["topic"],
        "topic_synset_id": pair["topic_synset_id"],
        "n_nodes": n_nodes,
        "intended_hops": intended_hops,
        "usable_hops": usable,
        "n_missing_centroids": n_missing,
        "complete": n_missing == 0,
    })
conn.close()

n = len(rows)
print(f"matched chains = {n}")
incomplete = [r for r in rows if not r["complete"]]
print(f"chains with >=1 missing centroid = {len(incomplete)}/{n}")
print(f"chains where usable_hops < intended_hops (a hop was DROPPED) = "
      f"{sum(r['usable_hops'] < r['intended_hops'] for r in rows)}/{n}")
print(f"chains with ZERO usable hops = "
      f"{sum(r['usable_hops'] == 0 for r in rows)}/{n}")

# coverage vs label: is complete-coverage correlated with live?
comp_live = sum(r["complete"] and r["y"] == 1 for r in rows)
comp_dead = sum(r["complete"] and r["y"] == 0 for r in rows)
inc_live = sum(not r["complete"] and r["y"] == 1 for r in rows)
inc_dead = sum(not r["complete"] and r["y"] == 0 for r in rows)
print("\ncoverage x label contingency:")
print(f"  complete:   live={comp_live} dead={comp_dead}")
print(f"  incomplete: live={inc_live} dead={inc_dead}")

# does 'complete' predict y within-topic? If yes -> coverage is a confound.
def within_topic_conc(rows, key, higher_is_live=True):
    by_t = defaultdict(list)
    for r in rows:
        by_t[r["topic_synset_id"]].append((r[key], r["y"]))
    c = t = tot = 0
    for pairs in by_t.values():
        for (v1, y1), (v2, y2) in combinations(pairs, 2):
            if y1 == y2:
                continue
            tot += 1
            lv, dv = (v1, v2) if y1 == 1 else (v2, v1)
            if lv == dv:
                t += 1
            elif (lv > dv) == higher_is_live:
                c += 1
    return ((c + 0.5 * t) / tot, tot) if tot else (float("nan"), 0)


a, tot = within_topic_conc([dict(r, comp=int(r["complete"])) for r in rows], "comp")
print(f"\nwithin-topic concordance of COMPLETE-coverage flag vs label = "
      f"{a:.3f} (pairs={tot})")
print("  (0.5 = coverage is label-neutral -> NOT a confound; "
      ">0.6 or <0.4 = coverage leaks)")

a2, tot2 = within_topic_conc(rows, "usable_hops")
print(f"within-topic concordance of usable_hops vs label = {a2:.3f} (pairs={tot2})")
a3, tot3 = within_topic_conc(rows, "n_missing_centroids", higher_is_live=True)
print(f"within-topic concordance of n_missing_centroids vs label = {a3:.3f} (pairs={tot3})")

# Distribution of missing centroids
from collections import Counter
print("\nn_missing_centroids distribution:",
      dict(sorted(Counter(r["n_missing_centroids"] for r in rows).items())))
print("usable_hops distribution:",
      dict(sorted(Counter(r["usable_hops"] for r in rows).items())))
