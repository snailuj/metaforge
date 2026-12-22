"""Stage 5: score the 60 pairs with the one model saved data can feed.

Path-Geometry only: the 19 Dec cascade features need the server's
lexicon_v2.db and no Stage 4 model is saved. The model is fitted on the judge's
labels (features_r1b, the 19 Dec training file) with every Stage 5 topic
removed, joined to the committed path geometry. Its scores are written before
any mark exists, so nothing about it can be tuned on the marks.

    python analysis/judge-score/stage5/model_scores.py
"""
from __future__ import annotations

import json
import logging
import sys

import numpy as np
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score
from sklearn.model_selection import StratifiedGroupKFold
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

from select_pairs import COMPLETION, DATA, GEOMETRY, jsonl

log = logging.getLogger("stage5.model")

MODEL = "Path-Geometry"
# Stage 4's family (SPEC4.md); same names and order as stage4/features.py.
PATH_FEATURES = ["max_hop_cos", "mean_hop_cos", "min_hop_cos", "std_hop_cos",
                 "n_hops", "detour_ratio"]
C_GRID = (0.01, 0.1, 1.0, 10.0)
LABELS = (COMPLETION, "data-pipeline/output/edge_harvest/features_r1b.jsonl")


def path_features(geometry: dict | None) -> dict:
    if geometry is None:
        return dict.fromkeys(PATH_FEATURES)
    total, endpoint = geometry["path_total_cos"], geometry["endpoint_cos_dist"]
    # same rule as detour_ratio in completion-harness metaphor_graph_features.py
    detour = total / endpoint if total and endpoint else None
    return {**{n: geometry[n] for n in PATH_FEATURES[:-1]}, "detour_ratio": detour}


def training_rows(labels: list[dict], pairs: list[dict]) -> list[dict]:
    """Judge rows on no Stage 5 topic, matched by topic id and by topic word."""
    ids = {p["topic"]["id"] for p in pairs}
    words = {p["topic"]["word"].lower() for p in pairs}
    return [r for r in labels
            if str(r["topic_synset_id"]) not in ids and r["topic"].lower() not in words]


def _pipeline(c: float) -> Pipeline:
    # 19 Dec model: median impute, scale, logistic regression, max_iter=2000.
    return Pipeline([("i", SimpleImputer(strategy="median", keep_empty_features=True)),
                     ("s", StandardScaler()),
                     ("m", LogisticRegression(C=c, max_iter=2000))])


def _matrix(rows, geometry):
    feats = [path_features(geometry.get(r["chain_signature"])) for r in rows]
    return np.array([[np.nan if f[n] is None else float(f[n]) for n in PATH_FEATURES] for f in feats])


def choose_c(x, y, groups) -> tuple[float, dict]:
    """C by 5-fold StratifiedGroupKFold over topics, seed 0, training rows only."""
    folds = list(StratifiedGroupKFold(n_splits=5, shuffle=True, random_state=0).split(x, y, groups))
    means = {}
    for c in C_GRID:
        aucs = [roc_auc_score(y[te], _pipeline(c).fit(x[tr], y[tr]).predict_proba(x[te])[:, 1])
                for tr, te in folds]
        means[c] = float(np.mean(aucs))
    best = max(C_GRID, key=lambda c: (means[c], -C_GRID.index(c)))
    log.info("inner AUC by C %s -> C=%s", means, best)
    return best, means


def build():
    """Return (scores JSONL text, fit summary). Pure given the committed inputs."""
    pairs = [json.loads(line) for line in (DATA / "stage5_pairs.jsonl").read_text().splitlines()]
    geometry = {g["chain_signature"]: g for g in jsonl(*GEOMETRY)}
    labels = jsonl(*LABELS)
    train = training_rows(labels, pairs)
    x, y = _matrix(train, geometry), np.array([int(r["y"]) for r in train])
    groups = np.array([str(r["topic_synset_id"]) for r in train])
    c, inner = choose_c(x, y, groups)
    model = _pipeline(c).fit(x, y)
    scores = model.predict_proba(_matrix([{"chain_signature": p["chain_signature"]} for p in pairs],
                                         geometry))[:, 1]
    text = "".join(json.dumps({"pair_id": p["pair_id"], "model": MODEL, "score": round(float(s), 12)},
                              sort_keys=True) + "\n" for p, s in zip(pairs, scores))
    summary = {
        "model": MODEL, "features": PATH_FEATURES, "labels": f"{COMPLETION}:{LABELS[1]}",
        "n_label_rows": len(labels), "n_train": len(train), "n_train_live": int(y.sum()),
        "n_train_topics": len(set(groups)), "dropped_for_stage5_topics": len(labels) - len(train),
        "train_rows_without_geometry": int(sum(r["chain_signature"] not in geometry for r in train)),
        "c_grid": list(C_GRID), "inner_auc_by_c": {str(k): v for k, v in inner.items()}, "c": c,
        "coefficients": dict(zip(PATH_FEATURES, map(float, model.named_steps["m"].coef_[0]))),
    }
    return text, summary


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(name)s %(message)s")
    text, summary = build()
    (DATA / "stage5_model_scores.jsonl").write_text(text)
    (DATA / "stage5_model_fit.json").write_text(json.dumps(summary, indent=2, sort_keys=True) + "\n")
    log.info("wrote %d scores; train %d rows, C=%s", text.count("\n"), summary["n_train"], summary["c"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
