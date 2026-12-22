import numpy as np
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score
from sklearn.model_selection import StratifiedGroupKFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from model import (C_GRID, fit_scores, inner_splits, paired_bootstrap,
                   training_rows, verdict)

NAMES = ["f", "g", "h"]


def synthetic(n, seed):
    """Rows with a weak signal, unequal scales and holes; topics of unequal size."""
    rng = np.random.default_rng(seed)
    rows = []
    for i in range(n):
        y = int(rng.random() < 0.45)
        topic = f"t{int(rng.integers(0, 23))}"
        rows.append({"y": y, "topic": topic, "topic_synset_id": topic,
                     "f": y * 0.8 + rng.normal(),
                     "g": None if i % 7 == 0 else 50 + 9 * rng.normal(),
                     "h": rng.normal() * 0.01})
    return rows


def matrix(rows):
    return np.array([[np.nan if r[n] is None else r[n] for n in NAMES] for r in rows])


def oracle_inner_auc(train, c):
    X, y = matrix(train), np.array([r["y"] for r in train])
    groups = [r["topic_synset_id"] for r in train]
    aucs = []
    for tr, te in StratifiedGroupKFold(5, shuffle=True, random_state=0).split(X, y, groups):
        pipe = make_pipeline(SimpleImputer(strategy="median"), StandardScaler(),
                             LogisticRegression(C=c, max_iter=2000)).fit(X[tr], y[tr])
        aucs.append(roc_auc_score(y[te], pipe.predict_proba(X[te])[:, 1]))
    return float(np.mean(aucs))


def test_inner_folds_keep_each_topic_whole():
    train = synthetic(150, 3)
    groups = [r["topic_synset_id"] for r in train]
    splits = inner_splits([r["y"] for r in train], groups)
    assert len(splits) == 5
    held = []
    for fit_on, held_out in splits:
        assert not {groups[i] for i in fit_on} & {groups[i] for i in held_out}
        held += list(held_out)
    assert sorted(held) == list(range(150))


def test_c_is_the_best_mean_fold_auc_on_the_training_rows():
    train, test = synthetic(150, 1), synthetic(40, 2)
    fit = fit_scores(train, test, NAMES)
    expected = {c: oracle_inner_auc(train, c) for c in (0.01, 0.1, 1, 10)}
    assert C_GRID == (0.01, 0.1, 1, 10)
    assert fit["inner_auc"] == expected
    assert fit["c"] == max(expected, key=expected.get)


def test_scores_come_from_the_chosen_c_refitted_on_all_training_rows():
    train, test = synthetic(150, 1), synthetic(40, 2)
    fit = fit_scores(train, test, NAMES)
    pipe = make_pipeline(SimpleImputer(strategy="median"), StandardScaler(),
                         LogisticRegression(C=fit["c"], max_iter=2000))
    pipe.fit(matrix(train), [r["y"] for r in train])
    np.testing.assert_allclose(fit["scores"], pipe.predict_proba(matrix(test))[:, 1])


def test_a_fixed_c_skips_the_search():
    train, test = synthetic(150, 1), synthetic(40, 2)
    fit = fit_scores(train, test, NAMES, c=0.5)
    pipe = make_pipeline(SimpleImputer(strategy="median"), StandardScaler(),
                         LogisticRegression(C=0.5, max_iter=2000))
    pipe.fit(matrix(train), [r["y"] for r in train])
    assert fit["c"] == 0.5 and fit["inner_auc"] == {}
    np.testing.assert_allclose(fit["scores"], pipe.predict_proba(matrix(test))[:, 1])


def test_test_labels_never_choose_anything():
    train, test = synthetic(150, 1), synthetic(40, 2)
    flipped = [{**r, "y": 1 - r["y"]} for r in test]
    a, b = fit_scores(train, test, NAMES), fit_scores(train, flipped, NAMES)
    assert a["c"] == b["c"] and a["inner_auc"] == b["inner_auc"]
    np.testing.assert_array_equal(a["scores"], b["scores"])


def test_a_column_with_no_values_is_kept_rather_than_crashing():
    train = [{**r, "g": None} for r in synthetic(150, 1)]
    test = [{**r, "g": None} for r in synthetic(40, 2)]
    assert len(fit_scores(train, test, NAMES)["scores"]) == 40


def test_training_rows_lose_every_gold_topic():
    train = [{"topic_synset_id": t} for t in ("1", "2", "3", "2")]
    assert training_rows(train, [{"topic_synset_id": "2"}]) == [train[0], train[2]]


def pair_auc(y, s):
    wins = [(a > b) + 0.5 * (a == b) for a, ya in zip(s, y) if ya for b, yb in zip(s, y) if not yb]
    return sum(wins) / len(wins)


def test_paired_bootstrap_matches_a_hand_written_one():
    rows = synthetic(60, 5)
    y = [r["y"] for r in rows]
    rng = np.random.default_rng(11)
    scores = {"base": list(rng.random(60)),
              "cand": [0.4 * label + rng.random() for label in y]}
    # two synsets can share a topic word; the unit is the synset, as in Stage 2
    for r in rows:
        r["topic"] = "w" + str(int(r["topic_synset_id"][1:]) // 3)
    topics = sorted({r["topic_synset_id"] for r in rows})
    draws = np.random.default_rng(0)
    diffs = []
    for _ in range(2000):
        idx = [i for t in draws.integers(0, len(topics), len(topics))
               for i, r in enumerate(rows) if r["topic_synset_id"] == topics[t]]
        ys = [y[i] for i in idx]
        if 0 < sum(ys) < len(ys):
            diffs.append(pair_auc(ys, [scores["cand"][i] for i in idx])
                         - pair_auc(ys, [scores["base"][i] for i in idx]))
    got = paired_bootstrap(rows, scores, "base")
    cand = got["cand"]
    assert cand["auc"] == pair_auc(y, scores["cand"])
    assert cand["diff"] == pair_auc(y, scores["cand"]) - pair_auc(y, scores["base"])
    np.testing.assert_allclose(cand["diff95"], np.percentile(diffs, [2.5, 97.5]))
    np.testing.assert_allclose(cand["diff9833"],
                               np.percentile(diffs, [100 * 0.05 / 6, 100 - 100 * 0.05 / 6]))
    assert cand["skipped"] == 2000 - len(diffs)
    assert got["base"]["diff95"] == [0.0, 0.0] and got["base"]["diff"] == 0.0
    assert got["base"]["auc95"][0] < got["base"]["auc"] < got["base"]["auc95"][1]
    assert cand["auc95"] != got["base"]["auc95"]


def test_one_class_draws_are_skipped_and_counted():
    rows = [{"y": 1, "topic_synset_id": "a"}, {"y": 0, "topic_synset_id": "b"}]
    got = paired_bootstrap(rows, {"base": [0.7, 0.2]}, "base")
    assert 900 < got["base"]["skipped"] < 1100
    assert got["base"]["auc95"] == [1.0, 1.0]


def test_verdict_needs_the_lower_end_above_zero():
    assert verdict({"diff95": [0.01, 0.2], "diff9833": [0.002, 0.3]}) == "PASS"
    assert verdict({"diff95": [0.01, 0.2], "diff9833": [-0.01, 0.3]}) == "PASS (weak evidence)"
    assert verdict({"diff95": [0.0, 0.2], "diff9833": [-0.1, 0.3]}) == "FAIL"
    assert verdict({"diff95": [-0.3, -0.1], "diff9833": [-0.4, -0.05]}) == "FAIL"
