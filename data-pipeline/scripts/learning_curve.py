"""Learning-curve harness for the metaphor-completion baseline.

Answers "how many gradings do we need?" by MEASURING the slope, not guessing:
trains a logistic model on cascade-derived features at increasing label counts
and watches the held-out, topic-grouped AUC + separation. Reports three models
under identical CV folds (paired):

  * null         — class-prior dummy (floor; AUC ~0.5)
  * cascade_only — the shipped hard-gate cascade scalar as a single feature
  * full         — logistic on all informative cascade features

Headline correctness property: cross-validation is grouped by topic_synset_id,
so no topic appears in both train and test (a vehicle's sibling metaphors can't
leak). Confidence bands are empirical 2.5/97.5 percentiles across
n_repeats x folds — honest for n~70 with no distributional assumption.
"""

import argparse
import json
import logging
import sys
from pathlib import Path

import numpy as np
from sklearn.dummy import DummyClassifier
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score
from sklearn.model_selection import StratifiedGroupKFold
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

sys.path.insert(0, str(Path(__file__).parent))
from utils import get_git_commit  # noqa: E402

log = logging.getLogger(__name__)

DEFAULT_FRACTIONS = (0.4, 0.55, 0.7, 0.85, 1.0)


def separation_score(y, p) -> float:
    """mean(p | y=1) - mean(p | y=0) — the product-aligned score gap.

    Matches evaluate_aptness's separation definition. Returns 0.0 if either
    class is absent (no gap is defined)."""
    y = np.asarray(y)
    p = np.asarray(p, dtype=float)
    pos, neg = p[y == 1], p[y == 0]
    if len(pos) == 0 or len(neg) == 0:
        return 0.0
    return float(pos.mean() - neg.mean())


def _f(v) -> float:
    return float(v) if v is not None else float("nan")


def to_matrix(rows: list[dict], feature_names: list[str]):
    """Build a float feature matrix; None becomes NaN (imputed in-fold)."""
    X = np.array([[_f(r.get(n)) for n in feature_names] for r in rows], dtype=float)
    if X.ndim == 1:
        X = X.reshape(len(rows), -1)
    return X, list(feature_names)


def select_features(rows: list[dict], feature_names: list[str]) -> list[str]:
    """Drop all-null and zero-variance columns (label-independent; e.g. the
    all-zero contrast_count). Logged so silent feature loss can't hide."""
    kept = []
    for n in feature_names:
        vals = [float(r[n]) for r in rows if r.get(n) is not None]
        if not vals:
            log.info("dropping all-null feature %s", n)
            continue
        if np.std(vals) == 0:
            log.info("dropping zero-variance feature %s", n)
            continue
        kept.append(n)
    return kept


def _make_estimator(kind: str = "logistic", C: float = 1.0):
    impute = SimpleImputer(strategy="median", add_indicator=True, keep_empty_features=True)
    if kind == "null":
        return Pipeline([("impute", impute), ("clf", DummyClassifier(strategy="prior"))])
    return Pipeline([
        ("impute", impute),
        ("scale", StandardScaler()),
        ("clf", LogisticRegression(class_weight="balanced", max_iter=2000, C=C)),
    ])


def _proba(est, X):
    p = est.predict_proba(X)
    return p[:, 1] if p.shape[1] > 1 else p[:, 0]


def _summarise(aucs: list[float], seps: list[float], total: int) -> dict:
    if not aucs:
        nan = float("nan")
        return {"auc_mean": nan, "auc_median": nan, "auc_lo": nan, "auc_hi": nan,
                "sep_mean": nan, "sep_lo": nan, "sep_hi": nan,
                "n_valid_folds": 0, "n_total_folds": total}
    a, s = np.array(aucs), np.array(seps)
    return {
        "auc_mean": float(a.mean()), "auc_median": float(np.median(a)),
        "auc_lo": float(np.percentile(a, 2.5)), "auc_hi": float(np.percentile(a, 97.5)),
        "sep_mean": float(s.mean()),
        "sep_lo": float(np.percentile(s, 2.5)), "sep_hi": float(np.percentile(s, 97.5)),
        "n_valid_folds": len(a), "n_total_folds": total,
    }


def fit_cv(X, y, groups, *, n_splits=5, n_repeats=20, seed=0, C=1.0, estimator="logistic") -> dict:
    """Repeated StratifiedGroupKFold. Held-out AUC + separation per fold, pooled
    to mean/median + empirical bands. Single-class test folds are skipped (AUC
    undefined) and excluded from the bands, not crashed on. Scaler/imputer are
    fit on the train fold only (leakage-safe via the Pipeline)."""
    X = np.asarray(X, dtype=float)
    y = np.asarray(y)
    groups = np.asarray(groups)
    aucs, seps, total = [], [], 0
    for rep in range(n_repeats):
        cv = StratifiedGroupKFold(n_splits=n_splits, shuffle=True, random_state=seed + rep)
        for tr, te in cv.split(X, y, groups):
            total += 1
            if len(np.unique(y[te])) < 2 or len(np.unique(y[tr])) < 2:
                continue
            est = _make_estimator(estimator, C)
            est.fit(X[tr], y[tr])
            p = _proba(est, X[te])
            aucs.append(roc_auc_score(y[te], p))
            seps.append(separation_score(y[te], p))
    return _summarise(aucs, seps, total)


def learning_curve_points(X, y, groups, *, fractions=DEFAULT_FRACTIONS,
                          n_splits=5, n_repeats=20, seed=0, C=1.0) -> list[dict]:
    """AUC vs training-set fraction. Each fold's train portion is randomly
    subsampled to ``frac`` BEFORE fitting; the held-out (disjoint-group) test
    portion is unchanged, so the curve reads pure generalisation against label
    count. A rising tail => more grading still pays off; a plateau => enough."""
    X = np.asarray(X, dtype=float)
    y = np.asarray(y)
    groups = np.asarray(groups)
    points = []
    for frac in fractions:
        aucs, train_sizes = [], []
        for rep in range(n_repeats):
            cv = StratifiedGroupKFold(n_splits=n_splits, shuffle=True, random_state=seed + rep)
            rng = np.random.RandomState(seed * 1000 + rep)
            for tr, te in cv.split(X, y, groups):
                if len(np.unique(y[te])) < 2:
                    continue
                k = max(2, int(round(frac * len(tr))))
                sub = tr if k >= len(tr) else rng.choice(tr, size=k, replace=False)
                if len(np.unique(y[sub])) < 2:
                    continue
                est = _make_estimator("logistic", C)
                est.fit(X[sub], y[sub])
                aucs.append(roc_auc_score(y[te], _proba(est, X[te])))
                train_sizes.append(len(sub))
        a = np.array(aucs)
        points.append({
            "frac": float(frac),
            "n_train": int(round(np.mean(train_sizes))) if train_sizes else 0,
            "auc_mean": float(a.mean()) if len(a) else float("nan"),
            "auc_lo": float(np.percentile(a, 2.5)) if len(a) else float("nan"),
            "auc_hi": float(np.percentile(a, 97.5)) if len(a) else float("nan"),
            "n_valid_folds": len(a),
        })
    return points


_MIN_GROUPS = 4  # below this StratifiedGroupKFold can't form a both-class train+test split


def group_curve_points(X, y, groups, *, group_counts, n_splits=5, n_repeats=20,
                       seed=0, C=1.0) -> list[dict]:
    """AUC vs NUMBER OF TOPICS — the breadth slope. For each target topic count
    ``m``, repeatedly sample ``m`` whole groups, run grouped CV within them, and
    pool held-out AUC. A still-rising curve at the full topic count means more
    DISTINCT TOPICS (not deeper grading of existing ones) is what pays off."""
    X = np.asarray(X, dtype=float)
    y = np.asarray(y)
    groups = np.asarray(groups)
    uniq = np.array(sorted(set(groups.tolist())))
    points = []
    for m in group_counts:
        if m < _MIN_GROUPS or m > len(uniq):
            continue
        aucs = []
        for rep in range(n_repeats):
            rng = np.random.RandomState(seed * 7 + rep)
            chosen = rng.choice(uniq, size=m, replace=False)
            mask = np.isin(groups, chosen)
            Xs, ys, gs = X[mask], y[mask], groups[mask]
            if len(np.unique(ys)) < 2:
                continue
            k = min(n_splits, m - 1)
            try:
                cv = StratifiedGroupKFold(n_splits=k, shuffle=True, random_state=seed + rep)
                for tr, te in cv.split(Xs, ys, gs):
                    if len(np.unique(ys[te])) < 2 or len(np.unique(ys[tr])) < 2:
                        continue
                    est = _make_estimator("logistic", C)
                    est.fit(Xs[tr], ys[tr])
                    aucs.append(roc_auc_score(ys[te], _proba(est, Xs[te])))
            except ValueError:
                continue  # stratification infeasible for this sample
        a = np.array(aucs)
        points.append({
            "n_groups": int(m),
            "auc_mean": float(a.mean()) if len(a) else float("nan"),
            "auc_lo": float(np.percentile(a, 2.5)) if len(a) else float("nan"),
            "auc_hi": float(np.percentile(a, 97.5)) if len(a) else float("nan"),
            "n_valid_folds": len(a),
        })
    return points


def run(rows: list[dict], feature_names: list[str], *, n_splits=5, n_repeats=20,
        seed=0, C=1.0, fractions=DEFAULT_FRACTIONS) -> dict:
    """Full harness: three paired baselines + the learning curve."""
    feats = select_features(rows, feature_names)
    X, _ = to_matrix(rows, feats)
    Xc, _ = to_matrix(rows, ["cascade_score_prod"])  # baseline always uses the shipped scalar
    y = np.array([r["y"] for r in rows])
    groups = np.array([str(r["topic_synset_id"]) for r in rows])

    kw = dict(n_splits=n_splits, n_repeats=n_repeats, seed=seed)
    baselines = {
        "null": fit_cv(X, y, groups, estimator="null", **kw),
        "cascade_only": fit_cv(Xc, y, groups, C=C, **kw),
        "full": fit_cv(X, y, groups, C=C, **kw),
    }
    curve = learning_curve_points(X, y, groups, fractions=fractions, C=C, **kw)
    n_groups = len(set(groups.tolist()))
    group_counts = sorted({c for c in (max(_MIN_GROUPS, n_groups // 3),
                                       n_groups // 2, (2 * n_groups) // 3,
                                       (5 * n_groups) // 6, n_groups)
                           if _MIN_GROUPS <= c <= n_groups})
    group_curve = group_curve_points(X, y, groups, group_counts=group_counts, C=C, **kw)
    return {
        "schema_version": 1,
        "n": len(rows),
        "n_groups": int(n_groups),
        "class_balance": {"live": int((y == 1).sum()), "dead": int((y == 0).sum())},
        "features_used": feats,
        "baselines": baselines,
        "curve": curve,
        "group_curve": group_curve,
        "config": {"n_splits": n_splits, "n_repeats": n_repeats, "seed": seed, "C": C,
                   "fractions": list(fractions)},
        "git_commit": get_git_commit(),
    }


def render_markdown_report(result: dict) -> str:
    b = result["baselines"]
    lines = [
        "# Completion learning-curve",
        "",
        f"- n={result['n']} (live {result['class_balance']['live']} / "
        f"dead {result['class_balance']['dead']}), groups={result['n_groups']}",
        f"- commit `{result['git_commit']}`, "
        f"{result['config']['n_repeats']}x{result['config']['n_splits']}-fold grouped CV",
        f"- features: {', '.join(result['features_used'])}",
        "",
        "## Models (held-out, topic-grouped)",
        "",
        "| model | AUC mean | AUC 95% band | separation | valid folds |",
        "|---|---|---|---|---|",
    ]
    for name in ("null", "cascade_only", "full"):
        m = b[name]
        lines.append(
            f"| {name} | {m['auc_mean']:.3f} | "
            f"[{m['auc_lo']:.3f}, {m['auc_hi']:.3f}] | "
            f"{m['sep_mean']:+.3f} [{m['sep_lo']:+.3f}, {m['sep_hi']:+.3f}] | "
            f"{m['n_valid_folds']}/{m['n_total_folds']} |"
        )
    lines += ["", "## Learning curve (AUC vs train size)", "",
              "| frac | n_train | AUC mean | 95% band |", "|---|---|---|---|"]
    for pt in result["curve"]:
        lines.append(
            f"| {pt['frac']:.2f} | {pt['n_train']} | {pt['auc_mean']:.3f} | "
            f"[{pt['auc_lo']:.3f}, {pt['auc_hi']:.3f}] |"
        )
    lines += ["", "## Topic-breadth curve (AUC vs number of topics)", "",
              "| topics | AUC mean | 95% band | valid folds |", "|---|---|---|---|"]
    for pt in result.get("group_curve", []):
        lines.append(
            f"| {pt['n_groups']} | {pt['auc_mean']:.3f} | "
            f"[{pt['auc_lo']:.3f}, {pt['auc_hi']:.3f}] | {pt['n_valid_folds']} |"
        )
    return "\n".join(lines) + "\n"


def _build_arg_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="Learning-curve harness over cascade features.")
    p.add_argument("--features", required=True, help="cascade_features.jsonl from extract_cascade_features")
    p.add_argument("--n-repeats", type=int, default=20)
    p.add_argument("--n-splits", type=int, default=5)
    p.add_argument("--seed", type=int, default=0)
    p.add_argument("--C", type=float, default=1.0)
    p.add_argument("-o", "--output", help="write result JSON here (also prints markdown to stderr)")
    p.add_argument("-v", "--verbose", action="store_true")
    return p


# Numeric feature columns the extractor emits (identity/label fields excluded).
_DEFAULT_FEATURES = [
    "shared_props_count", "topic_props_count", "vehicle_props_count", "jaccard_raw",
    "salience_sum_shared", "topic_concreteness", "vehicle_concreteness", "signed_delta",
    "ortony_score", "gate_passed", "cosine_distance", "re_rank_bonus",
    "type_diversity_bonus", "contrast_count", "cascade_score_prod",
]


def main(argv: list[str] | None = None) -> int:
    args = _build_arg_parser().parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO,
                        format="%(levelname)s: %(message)s")
    rows = [json.loads(line) for line in open(args.features, encoding="utf-8") if line.strip()]
    log.info("loaded %d feature rows from %s", len(rows), args.features)
    result = run(rows, _DEFAULT_FEATURES, n_splits=args.n_splits,
                 n_repeats=args.n_repeats, seed=args.seed, C=args.C)
    report = render_markdown_report(result)
    sys.stderr.write(report)
    if args.output:
        with open(args.output, "w", encoding="utf-8") as fh:
            json.dump(result, fh, indent=2)
        log.info("wrote result -> %s", args.output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
