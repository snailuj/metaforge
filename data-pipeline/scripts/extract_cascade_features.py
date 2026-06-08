"""Cascade feature extraction for the completion learning-curve harness.

For each graded ``(topic_synset_id, vehicle_synset_id)`` pair, emit a feature
vector derived from the cascade's own primitives, plus the binary live/dead
label. The decomposed features (ortony, cosine, re-rank, signed-delta) are
computed GATE-FREE so they survive for concreteness-reversed pairs that the
production hard gate would drop — the gate decision is itself retained as the
continuous ``signed_delta`` and the boolean ``gate_passed`` features. The
faithful shipped scalar (``cascade_score_prod``) is kept separately as the
cascade-only baseline.

All formulas are imported from the production scorer (``evaluate_aptness`` /
``evaluate_cascade``) so there is zero drift between extracted features and the
live cascade.
"""

import argparse
import json
import logging
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

from evaluate_aptness import SCORING_FNS, _get_properties  # noqa: E402
from evaluate_cascade import (  # noqa: E402
    CascadeConfig,
    _centroid,
    _concreteness,
    _cosine_distance,
    _re_rank_bonus,
    evaluate_cascade_pair,
)
from utils import get_git_commit  # noqa: E402
import grading_io  # noqa: E402

log = logging.getLogger(__name__)

# Main checkout (parents[4] from .worktrees/<name>/data-pipeline/scripts/) holds
# the typed 646MB lexicon_v2.db; the .worktrees/next copy is un-typed. See
# memory completion_baseline_harness / lexicon_db_freshness.
DEFAULT_DB = str(Path(__file__).resolve().parents[4] / "data-pipeline" / "output" / "lexicon_v2.db")

# M03 production-blessed cascade config (gate=1.0, alpha=1.0, additive, hard
# gate). Canonical definition: metaphor_spike_1a.PRODUCTION_CASCADE_CONFIG,
# documented in memory m03_cascade_winner_config. Re-pinned here so the harness
# does not import a spike module; the score it yields is the shipped scalar.
PROD_CONFIG = CascadeConfig(
    concreteness_threshold=1.0,
    ortony_scoring="jaccard_salience",
    alpha=1.0,
    composition="additive",
)

_EXCLUDED_TYPES = frozenset({"other"})

# Stable numeric-feature column order (cheapest/most-robust first).
FEATURE_ORDER = [
    "shared_props_count",
    "topic_props_count",
    "vehicle_props_count",
    "jaccard_raw",
    "salience_sum_shared",
    "topic_concreteness",
    "vehicle_concreteness",
    "signed_delta",
    "ortony_score",
    "gate_passed",
    "cosine_distance",
    "re_rank_bonus",
    "type_diversity_bonus",
    "contrast_count",
    "cascade_score_prod",
]


def _vocab_ids(conn: sqlite3.Connection, synset_id: str) -> set[int]:
    return {int(r[0]) for r in conn.execute(
        "SELECT vocab_id FROM synset_properties_curated WHERE synset_id = ?", (synset_id,))}


def _type_diversity_bonus(conn: sqlite3.Connection, shared_clusters: set[int]) -> float:
    """M05 bonus: distinct canonical property-types in the shared overlap.

    ``max(0, distinct_types - 1) / 5``, excluding 'other'/NULL — mirrors the Go
    forge type-diversity bonus (forge/cascade.go).
    """
    if not shared_clusters:
        return 0.0
    placeholders = ",".join("?" * len(shared_clusters))
    rows = conn.execute(
        f"SELECT DISTINCT dominant_type FROM vocab_clusters WHERE cluster_id IN ({placeholders})",
        tuple(shared_clusters),
    )
    types = {r[0] for r in rows if r[0] and r[0] not in _EXCLUDED_TYPES}
    return max(0, len(types) - 1) / 5.0


def _contrast_count(conn: sqlite3.Connection, vt: set[int], vv: set[int]) -> int:
    """Antonym overlaps between the two synsets' curated vocab ids (either orientation)."""
    if not vt or not vv:
        return 0
    a, b = ",".join("?" * len(vt)), ",".join("?" * len(vv))
    sql = (
        f"SELECT COUNT(*) FROM property_antonyms "
        f"WHERE (vocab_id_a IN ({a}) AND vocab_id_b IN ({b})) "
        f"   OR (vocab_id_a IN ({b}) AND vocab_id_b IN ({a}))"
    )
    params = tuple(vt) + tuple(vv) + tuple(vv) + tuple(vt)
    return int(conn.execute(sql, params).fetchone()[0])


def extract_pair_features(
    conn: sqlite3.Connection,
    topic_synset_id: str,
    vehicle_synset_id: str,
    config: CascadeConfig = PROD_CONFIG,
) -> dict:
    """Feature dict for one pair. Every FEATURE_ORDER key is present (None when
    a feature's inputs are absent). ``cascade_status`` carries the production
    scorer's status for attrition routing."""
    pa = _get_properties(conn, topic_synset_id)
    pb = _get_properties(conn, vehicle_synset_id)
    shared = set(pa) & set(pb)
    union = set(pa) | set(pb)

    ct = _concreteness(conn, topic_synset_id)
    cv = _concreteness(conn, vehicle_synset_id)
    signed_delta = (cv - ct) if (ct is not None and cv is not None) else None

    # Gate-free ortony: identical to the cascade's Stage-2 scorer call.
    ortony = SCORING_FNS[config.ortony_scoring](pa, pb) if (pa and pb) else None

    # Gate-free domain-distance: compute straight from centroids.
    va, vb = _centroid(conn, topic_synset_id), _centroid(conn, vehicle_synset_id)
    cosine_distance = _cosine_distance(va, vb) if (va is not None and vb is not None) else None
    re_rank_bonus = (
        _re_rank_bonus(cosine_distance, config.d_cap, config.rerank_exponent)
        if cosine_distance is not None else None
    )

    vt, vv = _vocab_ids(conn, topic_synset_id), _vocab_ids(conn, vehicle_synset_id)

    # Faithful shipped scalar (hard gate → 0.0 for gate-dropped, None for unscorable).
    prod = evaluate_cascade_pair(conn, topic_synset_id, vehicle_synset_id, config)

    return {
        "shared_props_count": len(shared),
        "topic_props_count": len(pa),
        "vehicle_props_count": len(pb),
        "jaccard_raw": (len(shared) / len(union)) if union else 0.0,
        "salience_sum_shared": sum(min(pa[c], pb[c]) for c in shared),
        "topic_concreteness": ct,
        "vehicle_concreteness": cv,
        "signed_delta": signed_delta,
        "ortony_score": ortony,
        "gate_passed": (1 if signed_delta >= config.concreteness_threshold else 0)
        if signed_delta is not None else None,
        "cosine_distance": cosine_distance,
        "re_rank_bonus": re_rank_bonus,
        "type_diversity_bonus": _type_diversity_bonus(conn, shared),
        "contrast_count": _contrast_count(conn, vt, vv),
        "cascade_score_prod": prod.final_score,
        "cascade_status": prod.status,
    }


def _synset_exists(conn: sqlite3.Connection, synset_id: str) -> bool:
    if not synset_id:
        return False
    return conn.execute(
        "SELECT 1 FROM synsets WHERE synset_id = ? LIMIT 1", (synset_id,)
    ).fetchone() is not None


def build_dataset(conn: sqlite3.Connection, verdicts_path: str) -> dict:
    """Assemble the labelled feature dataset over the binary live/dead corpus.

    Pairs whose topic or vehicle synset_id is absent from the ``synsets`` table
    (e.g. a verdict with an empty vehicle id) are dropped with a logged
    attrition counter — never silently. Pairs that resolve but lack curated
    properties on one side are RETAINED (sparsity is signal); their counts are
    0 and cascade-derived features are None.
    """
    rows: list[dict] = []
    attrition = {"unresolvable": 0}
    status_counts: dict[str, int] = {}

    for pair in grading_io.usable_pairs(verdicts_path):
        t, v = pair["topic_synset_id"], pair["vehicle_synset_id"]
        if not (_synset_exists(conn, t) and _synset_exists(conn, v)):
            attrition["unresolvable"] += 1
            log.warning("dropping unresolvable pair %s -> %s (sig %s)",
                        t or "''", v or "''", pair["chain_signature"][:12])
            continue
        feats = extract_pair_features(conn, t, v)
        status_counts[feats["cascade_status"]] = status_counts.get(feats["cascade_status"], 0) + 1
        rows.append({
            **feats,
            "y": pair["y"],
            "label": pair["label"],
            "topic": pair["topic"],
            "topic_synset_id": t,
            "vehicle_synset_id": v,
            "chain_signature": pair["chain_signature"],
        })

    n_live = sum(r["y"] == 1 for r in rows)
    return {
        "rows": rows,
        "feature_order": FEATURE_ORDER,
        "n_live": n_live,
        "n_dead": len(rows) - n_live,
        "n_groups": len({r["topic_synset_id"] for r in rows}),
        "attrition": attrition,
        "cascade_status_counts": status_counts,
        "config": {
            "db": None,  # filled by CLI
            "verdicts_path": verdicts_path,
            "git_commit": get_git_commit(),
            "cascade_config": {
                "concreteness_threshold": PROD_CONFIG.concreteness_threshold,
                "ortony_scoring": PROD_CONFIG.ortony_scoring,
                "composition": PROD_CONFIG.composition,
                "gate_mode": PROD_CONFIG.gate_mode,
            },
        },
    }


def _build_arg_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="Extract cascade features over graded live/dead pairs.")
    p.add_argument("--db", default=DEFAULT_DB, help="lexicon_v2.db (default: main-checkout typed DB)")
    p.add_argument("--verdicts", default=grading_io.DEFAULT_VERDICTS_PATH,
                   help="grading judgements JSONL (default: grading-live copy)")
    p.add_argument("-o", "--output", help="write dataset JSONL here (default: stdout summary only)")
    p.add_argument("-v", "--verbose", action="store_true")
    return p


def main(argv: list[str] | None = None) -> int:
    args = _build_arg_parser().parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO,
                        format="%(levelname)s: %(message)s")

    conn = sqlite3.connect(args.db)
    try:
        curated = conn.execute("SELECT COUNT(*) FROM synset_properties_curated").fetchone()[0]
        log.info("db=%s curated_rows=%d", args.db, curated)
        if curated < 500_000:
            log.warning("only %d curated rows — is this the typed main-checkout DB?", curated)
        ds = build_dataset(conn, args.verdicts)
    finally:
        conn.close()
    ds["config"]["db"] = args.db

    log.info("pairs=%d live=%d dead=%d groups=%d attrition=%s status=%s",
             len(ds["rows"]), ds["n_live"], ds["n_dead"], ds["n_groups"],
             ds["attrition"], ds["cascade_status_counts"])

    if args.output:
        with open(args.output, "w", encoding="utf-8") as fh:
            for row in ds["rows"]:
                fh.write(json.dumps(row) + "\n")
        log.info("wrote %d rows -> %s", len(ds["rows"]), args.output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
