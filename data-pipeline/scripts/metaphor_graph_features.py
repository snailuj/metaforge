"""Metaphor-graph features for the live/dead task — the curated-path signal.

Unlike the cascade features (endpoint property overlap, shown at chance), these
describe the SHAPE of the graded chain itself: the semantic geometry of the
path (smooth walk vs disjoint leap), the concept-types of the intermediate
bridge nodes, and the structural degree of the nodes in the deduped curated
graph. All features here are label-INDEPENDENT so they can be cross-validated
grouped by topic without leakage.

Run, then feed the emitted JSONL to learning_curve.py for the grouped-CV AUC.
"""

import argparse
import glob
import json
import logging
import sqlite3
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from evaluate_cascade import _centroid, _cosine_distance, _concreteness  # noqa: E402
import grading_io  # noqa: E402
from utils import get_git_commit  # noqa: E402

log = logging.getLogger(__name__)

_MAIN = Path(__file__).resolve().parents[4]
DEFAULT_DB = str(_MAIN / "data-pipeline" / "output" / "lexicon_v2.db")
DEFAULT_CHAINS = sorted(glob.glob(str(_MAIN / "data-pipeline" / "grading" / "*chains*.jsonl")))

# Feature columns (all label-independent → safe for grouped CV).
FEATURE_ORDER = [
    "n_hops",
    "endpoint_cos_dist",
    "path_total_cos",
    "max_hop_cos",
    "mean_hop_cos",
    "min_hop_cos",
    "std_hop_cos",
    "detour_ratio",
    "inter_mean_concreteness",
    "inter_min_concreteness",
    "inter_max_concreteness",
    "inter_concrete_frac",
    "topic_degree",
    "vehicle_degree",
    "inter_max_degree",
    "inter_mean_degree",
]


def index_chains(chain_paths: list[str]) -> dict:
    by_sig = {}
    for path in chain_paths:
        with open(path, encoding="utf-8") as fh:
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


def _node_ids(chain: dict) -> list[str]:
    return [s.get("synset_id") for s in chain["chain"] if s.get("synset_id")]


def build_degree_index(matched: list[tuple]) -> dict:
    """Undirected node degree over the deduped edge set of all graded chains."""
    adj: dict[str, set] = {}
    for _pair, chain in matched:
        ns = _node_ids(chain)
        for a, b in zip(ns, ns[1:]):
            if a == b:
                continue
            adj.setdefault(a, set()).add(b)
            adj.setdefault(b, set()).add(a)
    return {n: len(neigh) for n, neigh in adj.items()}


def _hop_distances(conn, node_ids: list[str]) -> list[float]:
    """Cosine distance between consecutive nodes' centroids (skips missing)."""
    cents = {n: _centroid(conn, n) for n in set(node_ids)}
    hops = []
    for a, b in zip(node_ids, node_ids[1:]):
        va, vb = cents.get(a), cents.get(b)
        if va is not None and vb is not None:
            d = _cosine_distance(va, vb)
            if d is not None:
                hops.append(d)
    return hops


def chain_features(conn, chain: dict, degree: dict) -> dict:
    ns = _node_ids(chain)
    inter = ns[1:-1]
    hops = _hop_distances(conn, ns)
    endpoint = None
    if len(ns) >= 2:
        va, vb = _centroid(conn, ns[0]), _centroid(conn, ns[-1])
        if va is not None and vb is not None:
            endpoint = _cosine_distance(va, vb)

    inter_conc = [c for c in (_concreteness(conn, n) for n in inter) if c is not None]
    hop_arr = np.array(hops) if hops else None
    path_total = float(hop_arr.sum()) if hop_arr is not None else None

    return {
        "n_hops": max(0, len(ns) - 1),
        "endpoint_cos_dist": endpoint,
        "path_total_cos": path_total,
        "max_hop_cos": float(hop_arr.max()) if hop_arr is not None else None,
        "mean_hop_cos": float(hop_arr.mean()) if hop_arr is not None else None,
        "min_hop_cos": float(hop_arr.min()) if hop_arr is not None else None,
        "std_hop_cos": float(hop_arr.std()) if hop_arr is not None and len(hop_arr) > 1 else None,
        "detour_ratio": (path_total / endpoint) if (path_total and endpoint) else None,
        "inter_mean_concreteness": float(np.mean(inter_conc)) if inter_conc else None,
        "inter_min_concreteness": float(np.min(inter_conc)) if inter_conc else None,
        "inter_max_concreteness": float(np.max(inter_conc)) if inter_conc else None,
        "inter_concrete_frac": (sum(c > 3.5 for c in inter_conc) / len(inter_conc)) if inter_conc else None,
        "topic_degree": degree.get(ns[0], 0) if ns else 0,
        "vehicle_degree": degree.get(ns[-1], 0) if ns else 0,
        "inter_max_degree": max((degree.get(n, 0) for n in inter), default=0),
        "inter_mean_degree": float(np.mean([degree.get(n, 0) for n in inter])) if inter else 0.0,
    }


def build_dataset(conn, verdicts_path: str, chain_paths: list[str]) -> dict:
    by_sig = index_chains(chain_paths)
    pairs = grading_io.usable_pairs(verdicts_path)
    matched = [(p, by_sig[p["chain_signature"]]) for p in pairs if p["chain_signature"] in by_sig]
    log.info("graded pairs=%d matched_to_chains=%d indexed_chains=%d",
             len(pairs), len(matched), len(by_sig))
    degree = build_degree_index(matched)

    rows = []
    for pair, chain in matched:
        feats = chain_features(conn, chain, degree)
        rows.append({
            **feats,
            "y": pair["y"],
            "label": pair["label"],
            "topic": pair["topic"],
            "topic_synset_id": pair["topic_synset_id"],
            "vehicle_synset_id": pair["vehicle_synset_id"],
            "chain_signature": pair["chain_signature"],
        })
    n_live = sum(r["y"] == 1 for r in rows)
    return {
        "rows": rows, "feature_order": FEATURE_ORDER,
        "n_live": n_live, "n_dead": len(rows) - n_live,
        "n_groups": len({r["topic_synset_id"] for r in rows}),
        "git_commit": get_git_commit(),
    }


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description="Build metaphor-graph path/structure features.")
    p.add_argument("--db", default=DEFAULT_DB)
    p.add_argument("--verdicts", default=grading_io.DEFAULT_VERDICTS_PATH)
    p.add_argument("--chains", nargs="*", default=DEFAULT_CHAINS)
    p.add_argument("-o", "--output", required=True)
    p.add_argument("-v", "--verbose", action="store_true")
    args = p.parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO,
                        format="%(levelname)s: %(message)s")
    conn = sqlite3.connect(args.db)
    try:
        ds = build_dataset(conn, args.verdicts, args.chains)
    finally:
        conn.close()
    with open(args.output, "w", encoding="utf-8") as fh:
        for row in ds["rows"]:
            fh.write(json.dumps(row) + "\n")
    log.info("wrote %d rows (live=%d dead=%d groups=%d) -> %s",
             len(ds["rows"]), ds["n_live"], ds["n_dead"], ds["n_groups"], args.output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
