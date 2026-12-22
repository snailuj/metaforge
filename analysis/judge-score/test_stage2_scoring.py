"""Guards: every Stage 2 figure follows SPEC2.md -- kappa and AUC as defined
there, intervals drawn by whole topics, undefined draws counted, and one fresh
rng per figure. Expected values are worked by hand or drawn with numpy here."""
import json

import numpy as np
import pytest
from sklearn.metrics import cohen_kappa_score

import stage2_scoring as s2


def calls(table, *, frozen=False, topic="1", run="old", prefix="s"):
    """One call per confusion cell count; rows are gold 0/1, columns pred 0/1."""
    out = []
    for gold in (0, 1):
        for pred in (0, 1):
            for _ in range(table[gold][pred]):
                out.append({"run": run, "rep": 0, "topic": topic, "frozen": frozen,
                            "chain_signature": f"{prefix}{len(out)}",
                            "gold": gold, "pred": pred})
    return out


def test_kappa_on_a_known_table():
    # po = 45/60, pe = (40*35 + 20*25)/3600, so kappa = 8/17.
    rows = calls([[30, 10], [5, 15]])
    assert s2.kappa([r["gold"] for r in rows],
                    [r["pred"] for r in rows]) == pytest.approx(8 / 17)


@pytest.mark.parametrize("gold, pred", [
    ([1, 1, 1], [0, 1, 1]), ([0, 1, 1], [0, 0, 0]), ([], []),
], ids=["one-gold-class", "one-pred-class", "empty"])
def test_kappa_is_undefined_for_one_class(gold, pred):
    assert s2.kappa(gold, pred) is None


def test_auc_counts_a_tie_as_half():
    # Six (live, dead) pairs: 3 won, 1 tied, 2 lost.
    assert s2.auc([1, 1, 0, 0, 1], [0.9, 0.4, 0.4, 0.2, 0.1]) == pytest.approx(3.5 / 6)


@pytest.mark.parametrize("y", [[1, 1], [0, 0], []], ids=["live", "dead", "empty"])
def test_auc_is_undefined_for_one_class(y):
    assert s2.auc(y, [0.3, 0.7][:len(y)]) is None


def test_majority_vote_takes_the_commonest_pred_and_abstains_on_a_tie():
    preds = {"a": [1, 1, 0, None, 1], "b": [0, 1, None], "c": [None, None],
             "d": [0, 0, 1]}
    rows = [{"chain_signature": sig, "rep": rep, "topic": f"t-{sig}", "gold": 1,
             "pred": pred, "frozen": sig == "d"}
            for sig, votes in preds.items() for rep, pred in enumerate(votes)]
    got = {r["chain_signature"]: r for r in s2.majority_pairs(rows)}
    assert {sig: r["pred"] for sig, r in got.items()} == {
        "a": 1, "b": None, "c": None, "d": 0}
    assert got["d"] == {"chain_signature": "d", "topic": "t-d", "gold": 1,
                        "pred": 0, "frozen": True}


# Topic sizes 1, 2 and 3; as strings the ids sort "10", "100", "9".
UNEVEN = [{"topic": t, "chain_signature": sig, "n": n}
          for n, (t, sig) in enumerate([("9", "a"), ("10", "b"), ("10", "b"),
                                        ("100", "c"), ("100", "d"), ("100", "e")])]


def expected_draws(by_topic, sorted_topics, n=2000):
    rng = np.random.default_rng(0)
    T = len(sorted_topics)
    return [sorted(x for i in rng.integers(0, T, T) for x in by_topic[sorted_topics[i]])
            for _ in range(n)]


def test_topic_bootstrap_draws_whole_topics_in_string_order():
    seen = []

    def stat(rows):
        seen.append(sorted(r["n"] for r in rows))
        return float(sum(r["n"] for r in rows))

    got = s2.topic_interval(UNEVEN, stat)
    want = expected_draws({"10": [1, 2], "100": [3, 4, 5], "9": [0]}, ["10", "100", "9"])
    assert seen[0] == [0, 1, 2, 3, 4, 5]  # the point is on all rows
    assert seen[1:] == want
    lo, hi = np.percentile([sum(d) for d in want], [2.5, 97.5])
    assert got == {"point": 15.0, "lo": lo, "hi": hi, "skipped": 0,
                   "n_rows": 6, "n_pairs": 5, "n_topics": 3}


def test_each_figure_starts_from_a_fresh_rng():
    def draws_of(rows):
        seen = []
        s2.topic_interval(rows, lambda r: seen.append([x["n"] for x in r]) or 0.0)
        return seen

    first = draws_of(UNEVEN)
    draws_of(UNEVEN[:4])
    assert draws_of(UNEVEN) == first


def test_undefined_draws_are_skipped_and_counted():
    rows = [{"topic": "1", "chain_signature": "a", "gold": 0, "pred": 0},
            {"topic": "2", "chain_signature": "b", "gold": 1, "pred": 1}]
    rng = np.random.default_rng(0)
    same = sum(len(set(rng.integers(0, 2, 2))) == 1 for _ in range(2000))
    got = s2.topic_interval(rows, s2.kappa_stat)
    assert 0 < same < 2000
    assert got["skipped"] == same
    assert (got["point"], got["lo"], got["hi"]) == (1.0, 1.0, 1.0)


def test_a_figure_with_no_rows_has_no_interval():
    assert s2.topic_interval([], s2.kappa_stat) == {
        "point": None, "lo": None, "hi": None, "skipped": 2000,
        "n_rows": 0, "n_pairs": 0, "n_topics": 0}


FROZEN = calls([[3, 1], [1, 3]], frozen=True, topic="1", prefix="f")     # kappa 1/2
OPEN = calls([[5, 1], [2, 2]], frozen=False, topic="2", prefix="o")      # kappa 8/23


def test_frozen_minus_nonfrozen_is_the_difference_of_the_two_kappas():
    assert s2.frozen_minus_nonfrozen(FROZEN + OPEN) == pytest.approx(1 / 2 - 8 / 23)


@pytest.mark.parametrize("rows", [FROZEN, OPEN], ids=["no-nonfrozen", "no-frozen"])
def test_frozen_minus_nonfrozen_needs_both_sides(rows):
    assert s2.frozen_minus_nonfrozen(rows) is None


def test_june_figures_split_by_run_frozen_flag_and_unit():
    abstained = {**OPEN[0], "pred": None, "chain_signature": "gone"}
    second_vote = [{**r, "rep": 1} for r in FROZEN]
    cleaned = calls([[2, 0], [0, 1]], run="cleaned", prefix="c")
    got = s2.june_figures(FROZEN + second_vote + OPEN + [abstained] + cleaned)
    assert list(got) == ["June-Kappa-All", "June-Kappa-Frozen",
                         "June-Kappa-Nonfrozen", "June-Frozen-Minus-Nonfrozen"]
    old = lambda name, unit: got[name]["old"][unit]
    assert old("June-Kappa-Frozen", "calls")["point"] == pytest.approx(0.5)
    assert old("June-Kappa-Frozen", "calls")["n_rows"] == 16
    assert old("June-Kappa-Frozen", "pairs")["n_rows"] == 8
    assert old("June-Kappa-Nonfrozen", "calls")["point"] == pytest.approx(8 / 23)
    assert old("June-Kappa-Nonfrozen", "calls")["n_rows"] == 10
    assert old("June-Kappa-Nonfrozen", "calls")["abstained"] == 1
    assert old("June-Kappa-Nonfrozen", "pairs")["abstained"] == 1
    assert old("June-Kappa-Frozen", "calls")["abstained"] == 0
    assert old("June-Kappa-All", "calls")["n_rows"] == 26
    assert old("June-Kappa-All", "pairs")["n_rows"] == 18
    assert old("June-Frozen-Minus-Nonfrozen", "calls")["n_rows"] == 26
    # Calls: frozen rows count twice, non-frozen once.
    assert old("June-Frozen-Minus-Nonfrozen", "calls")["point"] == pytest.approx(
        1 / 2 - 8 / 23)
    assert got["June-Kappa-All"]["cleaned"]["calls"]["point"] == pytest.approx(1.0)
    assert got["June-Kappa-All"]["cleaned"]["calls"]["n_rows"] == 3


def test_auc_figures_split_by_frozen_flag():
    rows = [{"chain_signature": str(i), "topic": str(i % 2), "y": y, "score": score,
             "frozen": frozen}
            for i, (y, score, frozen) in enumerate([
                (1, 0.9, True), (0, 0.2, True), (0, 0.95, True),
                (1, 0.3, False), (0, 0.92, False)])]
    got = s2.auc_figures(rows)
    assert {k: (v["point"], v["n_rows"]) for k, v in got.items()} == {
        "AUC-All": (pytest.approx(2 / 6), 5),
        "AUC-Frozen": (pytest.approx(0.5), 3),
        "AUC-Nonfrozen": (pytest.approx(0.0), 2)}


def test_july_width_resamples_the_rounded_pair_table():
    got = s2.july_width([[103, 7], [35, 45]])
    assert got["pairs_table"] == [[21, 1], [7, 9]]
    assert got["point_of_table"] == pytest.approx(364 / 668)
    rng = np.random.default_rng(0)
    values = []
    for _ in range(2000):
        cells = rng.multinomial(38, np.array([21, 1, 7, 9]) / 38)
        gold = np.repeat([0, 0, 1, 1], cells)
        pred = np.repeat([0, 1, 0, 1], cells)
        if len(set(gold)) == 2 and len(set(pred)) == 2:
            values.append(cohen_kappa_score(gold, pred))
    lo, hi = np.percentile(values, [2.5, 97.5])
    assert (got["lo"], got["hi"]) == (pytest.approx(lo), pytest.approx(hi))
    assert got["sd"] == pytest.approx(np.std(values))
    assert got["skipped"] == 2000 - len(values)
    assert (got["n_rows"], got["n_pairs"], got["n_topics"]) == (38, 38, None)


def test_tuning_optimism_is_the_sd_times_the_expected_maximum_of_six():
    assert s2.tuning_optimism(0.2) == {"sd": 0.2, "versions": 6, "factor": 1.267,
                                       "excess": pytest.approx(0.2534)}


def figures(frozen_lo=0.31, diff=(-0.1, 0.2), auc_all=0.6, auc_frozen=0.55):
    def both(fig):
        return {run: {"calls": dict(fig), "pairs": dict(fig)} for run in ("old", "cleaned")}
    return {
        "June-Kappa-Frozen": both({"lo": frozen_lo, "hi": 0.9}),
        "June-Frozen-Minus-Nonfrozen": both({"lo": diff[0], "hi": diff[1]}),
        "AUC-All": {"lo": auc_all}, "AUC-Frozen": {"lo": auc_frozen}}


JUNE_GATE, NOT_INFLATED, BEATS_CHANCE = (
    "Judge-Clears-June-Gate", "Judge-Not-Inflated-By-Tuning", "Features-Beat-Chance")


@pytest.mark.parametrize("change, mark, verdict", [
    ({}, JUNE_GATE, "PASS"),
    ({"frozen_lo": 0.30}, JUNE_GATE, "PASS"),
    ({"frozen_lo": 0.29}, JUNE_GATE, "FAIL"),
    ({"frozen_lo": None}, JUNE_GATE, "FAIL (not evaluable)"),
    ({}, NOT_INFLATED, "PASS"),
    ({"diff": (0.01, 0.2)}, NOT_INFLATED, "FAIL"),
    ({"diff": (-0.3, -0.01)}, NOT_INFLATED, "FAIL"),
    ({"diff": (None, None)}, NOT_INFLATED, "FAIL (not evaluable)"),
    ({}, BEATS_CHANCE, "PASS"),
    ({"auc_all": 0.50}, BEATS_CHANCE, "FAIL"),
    ({"auc_frozen": 0.49}, BEATS_CHANCE, "FAIL"),
    ({"auc_frozen": None}, BEATS_CHANCE, "FAIL (not evaluable)"),
])
def test_pass_marks_read_the_interval(change, mark, verdict):
    assert s2.pass_marks(figures(**change))[mark] == verdict


@pytest.mark.parametrize("run, unit", [("old", "calls"), ("cleaned", "pairs")])
def test_june_marks_need_every_run_and_unit(run, unit):
    figs = figures()
    figs["June-Kappa-Frozen"][run][unit]["lo"] = 0.1
    figs["June-Frozen-Minus-Nonfrozen"][run][unit]["lo"] = 0.05
    got = s2.pass_marks(figs)
    assert (got[JUNE_GATE], got[NOT_INFLATED]) == ("FAIL", "FAIL")


def test_cli_writes_one_entry_per_figure_id_from_the_input_files(tmp_path, capsys):
    june = tmp_path / "june.jsonl"
    scores = tmp_path / "auc.jsonl"
    june.write_text("".join(json.dumps(r) + "\n" for r in FROZEN + OPEN))
    scores.write_text("".join(json.dumps(
        {"chain_signature": str(i), "topic": str(i % 3), "y": i % 2,
         "score": i / 10, "frozen": i < 4}) + "\n" for i in range(8)))
    out = tmp_path / "figures.json"
    argv = ["--june", str(june), "--auc", str(scores), "--out", str(out)]
    assert s2.main(argv) == 0
    first = out.read_text()
    got = json.loads(first)
    assert list(got) == [
        "June-Kappa-All", "June-Kappa-Frozen", "June-Kappa-Nonfrozen",
        "June-Frozen-Minus-Nonfrozen", "AUC-All", "AUC-Frozen", "AUC-Nonfrozen",
        "July-Kappa-Width", "Tuning-Optimism"]
    assert got["June-Kappa-All"]["old"]["calls"]["n_rows"] == 18
    assert got["AUC-All"]["n_rows"] == 8
    assert got["July-Kappa-Width"]["pairs_table"] == [[21, 1], [7, 9]]
    assert got["Tuning-Optimism"]["sd"] == got["July-Kappa-Width"]["sd"]
    printed = capsys.readouterr().out
    assert "PASSMARK Features-Beat-Chance" in printed
    assert "STAGE2 June-Kappa-All old calls" in printed
    assert s2.main(argv) == 0 and out.read_text() == first
