"""The SPEC4 model, nested topic split and paired topic bootstrap."""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import GridSearchCV, StratifiedGroupKFold
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from stage2_scoring import auc  # noqa: E402

C_GRID = (0.01, 0.1, 1, 10)
DRAWS = 2000
LEVEL95 = (2.5, 97.5)
LEVEL9833 = (100 * 0.05 / 6, 100 - 100 * 0.05 / 6)  # Bonferroni over three families


def training_rows(train: list[dict], gold: list[dict]) -> list[dict]:
    held_out = {r["topic_synset_id"] for r in gold}
    return [r for r in train if r["topic_synset_id"] not in held_out]


def inner_splits(y, groups) -> list:
    folds = StratifiedGroupKFold(5, shuffle=True, random_state=0)
    return list(folds.split(np.zeros(len(y)), y, groups))


def _matrix(rows, names):
    return np.array([[np.nan if r.get(n) is None else float(r[n]) for n in names] for r in rows])


def _pipeline(c):
    return Pipeline([("i", SimpleImputer(strategy="median", keep_empty_features=True)),
                     ("s", StandardScaler()),
                     ("m", LogisticRegression(C=c, max_iter=2000))])


def fit_scores(train: list[dict], test: list[dict], names: list[str], *, c=None) -> dict:
    """Live probability for each test row. C is searched on the training rows unless given."""
    X, y = _matrix(train, names), np.array([r["y"] for r in train])
    inner = {}
    if c is None:
        splits = inner_splits(y, [r["topic_synset_id"] for r in train])
        search = GridSearchCV(_pipeline(1.0), {"m__C": list(C_GRID)}, scoring="roc_auc",
                              cv=splits, refit=True, error_score="raise").fit(X, y)
        inner = {value: float(score) for value, score in
                 zip(C_GRID, search.cv_results_["mean_test_score"])}
        model, c = search.best_estimator_, search.best_params_["m__C"]
    else:
        model = _pipeline(c).fit(X, y)
    return {"scores": model.predict_proba(_matrix(test, names))[:, 1], "c": c, "inner_auc": inner}


def _interval(values, level):
    return [float(v) for v in np.percentile(values, level)]


def paired_bootstrap(rows: list[dict], scores: dict, baseline: str) -> dict:
    """AUC and AUC minus baseline for every model, over the same draws of topics.

    The draws are those of stage2_scoring.topic_interval.
    """
    y = np.array([r["y"] for r in rows])
    scores = {name: np.asarray(s, dtype=float) for name, s in scores.items()}
    by_topic: dict[str, list[int]] = {}
    for i, r in enumerate(rows):
        by_topic.setdefault(str(r["topic_synset_id"]), []).append(i)
    topics = sorted(by_topic)
    rng = np.random.default_rng(0)
    drawn_aucs = {name: [] for name in scores}
    for _ in range(DRAWS):
        idx = [i for t in rng.integers(0, len(topics), len(topics)) for i in by_topic[topics[t]]]
        if len(set(y[idx].tolist())) < 2:
            continue
        for name, s in scores.items():
            drawn_aucs[name].append(auc(y[idx], s[idx]))
    point = {name: auc(y, s) for name, s in scores.items()}
    out = {}
    for name in scores:
        diffs = np.subtract(drawn_aucs[name], drawn_aucs[baseline])
        out[name] = {"auc": point[name], "auc95": _interval(drawn_aucs[name], LEVEL95),
                     "diff": point[name] - point[baseline],
                     "diff95": _interval(diffs, LEVEL95), "diff9833": _interval(diffs, LEVEL9833),
                     "skipped": DRAWS - len(diffs)}
    return out


def verdict(figure: dict) -> str:
    if figure["diff95"][0] <= 0:
        return "FAIL"
    return "PASS" if figure["diff9833"][0] > 0 else "PASS (weak evidence)"
