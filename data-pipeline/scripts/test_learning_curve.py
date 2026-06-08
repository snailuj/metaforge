"""Tests for learning_curve — group-aware CV harness over cascade features.

Synthetic-only (no DB). Covers: separation_score, leakage-safe grouped CV (the
headline correctness property), single-class fold guard, baselines, and the
end-to-end run/curve shape.
"""

import numpy as np
import pytest

import learning_curve as lc


def test_separation_score_basic():
    y = np.array([1, 1, 0, 0])
    p = np.array([0.9, 0.8, 0.2, 0.1])
    assert lc.separation_score(y, p) == pytest.approx(0.7)


def test_separation_score_no_signal_is_zero():
    y = np.array([1, 0, 1, 0])
    p = np.array([0.5, 0.5, 0.5, 0.5])
    assert lc.separation_score(y, p) == pytest.approx(0.0)


def _generalisable(n_groups=12, per=6, seed=0):
    """A feature that genuinely predicts y and generalises across groups."""
    rng = np.random.RandomState(seed)
    X, y, g = [], [], []
    for gi in range(n_groups):
        for _ in range(per):
            label = rng.randint(0, 2)
            X.append([label + rng.normal(0, 0.3)])  # signal generalises
            y.append(label)
            g.append(gi)
    return np.array(X), np.array(y), np.array(g)


def test_fit_cv_recovers_generalisable_signal():
    X, y, g = _generalisable()
    out = lc.fit_cv(X, y, g, n_splits=4, n_repeats=4, seed=0)
    assert out["auc_mean"] > 0.85
    assert out["n_valid_folds"] > 0
    assert out["auc_lo"] <= out["auc_mean"] <= out["auc_hi"]


def test_fit_cv_random_features_near_half():
    rng = np.random.RandomState(1)
    X = rng.normal(size=(72, 3))
    y = rng.randint(0, 2, size=72)
    g = np.repeat(np.arange(12), 6)
    out = lc.fit_cv(X, y, g, n_splits=4, n_repeats=5, seed=0)
    assert 0.3 < out["auc_mean"] < 0.7


def _group_identity(n_groups=10, per=8, seed=0):
    """Label is memorisable ONLY from group identity (one-hot). A leak-free CV
    cannot generalise to unseen groups; a row-grouped (leaky) CV can."""
    rng = np.random.RandomState(seed)
    labels = np.array([0, 1] * (n_groups // 2))
    rng.shuffle(labels)
    X, y, g = [], [], []
    eye = np.eye(n_groups)
    for gi in range(n_groups):
        for _ in range(per):
            X.append(eye[gi])          # one-hot group membership
            y.append(int(labels[gi]))
            g.append(gi)
    return np.array(X), np.array(y), np.array(g)


def test_grouped_cv_blocks_leakage():
    """The headline guard: grouping by topic must prevent the model from
    memorising group identity. Grouped AUC ~0.5; row-grouped (leaky) AUC high."""
    X, y, g = _group_identity()
    grouped = lc.fit_cv(X, y, g, n_splits=5, n_repeats=4, seed=0)
    leaky = lc.fit_cv(X, y, groups=np.arange(len(y)), n_splits=5, n_repeats=4, seed=0)
    assert grouped["auc_mean"] < 0.7
    assert leaky["auc_mean"] > grouped["auc_mean"] + 0.2


def test_single_class_fold_guard():
    """Folds whose held-out set is single-class are skipped, not crashed on."""
    # Two groups are entirely one class → some folds will be single-class.
    X = np.random.RandomState(2).normal(size=(40, 2))
    y = np.array([1] * 20 + [0] * 20)
    g = np.repeat(np.arange(8), 5)  # groups align with class blocks → single-class folds
    out = lc.fit_cv(X, y, g, n_splits=4, n_repeats=3, seed=0)
    assert out["n_valid_folds"] <= out["n_total_folds"]
    assert out["auc_mean"] == out["auc_mean"]  # not NaN


def test_null_baseline_near_half():
    X, y, g = _generalisable()
    out = lc.fit_cv(X, y, g, n_splits=4, n_repeats=4, seed=0, estimator="null")
    assert 0.35 < out["auc_mean"] < 0.65


def test_select_features_drops_constant_and_allnull():
    rows = [
        {"a": 1.0, "b": 0.0, "c": None},
        {"a": 2.0, "b": 0.0, "c": None},
        {"a": 3.0, "b": 0.0, "c": None},
    ]
    kept = lc.select_features(rows, ["a", "b", "c"])
    assert kept == ["a"]  # b constant, c all-null


def test_to_matrix_none_becomes_nan():
    rows = [{"a": 1.0, "b": None}, {"a": None, "b": 2.0}]
    X, names = lc.to_matrix(rows, ["a", "b"])
    assert np.isnan(X[0, 1]) and np.isnan(X[1, 0])
    assert names == ["a", "b"]


def test_group_curve_varies_topic_count():
    X, y, g = _generalisable(n_groups=12, per=6)
    pts = lc.group_curve_points(X, y, g, group_counts=(6, 9, 12),
                                n_splits=3, n_repeats=4, seed=0)
    counts = [p["n_groups"] for p in pts]
    assert counts == [6, 9, 12]
    for p in pts:
        assert {"n_groups", "auc_mean", "auc_lo", "auc_hi", "n_valid_folds"} <= p.keys()


def test_group_curve_skips_infeasible_counts():
    X, y, g = _generalisable(n_groups=8, per=6)
    pts = lc.group_curve_points(X, y, g, group_counts=(3, 6, 20),
                                n_splits=3, n_repeats=2, seed=0)
    # 3 is below the 4-group floor; 20 exceeds available groups → both skipped
    assert [p["n_groups"] for p in pts] == [6]


def test_run_returns_baselines_and_curve():
    X, y, g = _generalisable(n_groups=12, per=6)
    rows = [{"f0": float(X[i, 0]), "cascade_score_prod": float(X[i, 0]),
             "y": int(y[i]), "topic_synset_id": str(g[i])} for i in range(len(y))]
    result = lc.run(rows, ["f0", "cascade_score_prod"], n_splits=4, n_repeats=3, seed=0)
    assert {"null", "cascade_only", "full"} <= result["baselines"].keys()
    assert result["baselines"]["full"]["auc_mean"] > result["baselines"]["null"]["auc_mean"]
    assert len(result["curve"]) >= 2
    for pt in result["curve"]:
        assert {"frac", "n_train", "auc_mean", "auc_lo", "auc_hi"} <= pt.keys()
