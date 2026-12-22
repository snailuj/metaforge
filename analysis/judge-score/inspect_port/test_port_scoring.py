"""Guards: a reply becomes live, dead or abstain exactly as the harness read it,
and kappa and accuracy count only rows that have both a gold label and a verdict."""
import math

import pytest
from inspect_ai.scorer import SampleScore, Score

import scoring


@pytest.mark.parametrize("reply, verdict", [
    ('{"verdict": "live"}', "live"),
    ('{"verdict": "dead"}', "dead"),
    ('{"verdict": " LIVE\\n"}', "live"),
    ('```json\n{"verdict": "dead"}\n```', "dead"),
    ('{"verdict": "live"}\n\nThe image lands.', "live"),
    ('My call: {"verdict": "dead"}', "dead"),
    ('{"verdict": "probably live"}', "abstain"),
    ('{"answer": "live"}', "abstain"),
    ('{"verdict": 1}', "abstain"),
    ('[{"verdict": "live"}]', "abstain"),
    ('"live"', "abstain"),
    ("live", "abstain"),
    ('{"verdict": ', "abstain"),
    ("", "abstain"),
])
def test_reply_is_read_as_the_harness_read_it(reply, verdict):
    assert scoring.verdict_of(reply) == verdict


def scored(*rows):
    return [SampleScore(score=Score(value=pred, metadata={"gold": gold}))
            for gold, pred in rows]


# Gold (dead, live) by judge (dead, live): [[3, 1], [2, 4]]. Agreement 0.7,
# chance 0.4 x 0.5 + 0.6 x 0.5 = 0.5, so kappa 0.4.
TABLE = ([("dead", "dead")] * 3 + [("dead", "live")]
         + [("live", "dead")] * 2 + [("live", "live")] * 4)
UNSCORED = [("dead", "abstain")] * 3 + [("live", "abstain"), ("", "live"), ("", "dead")]


def test_kappa_on_a_known_table_ignores_abstentions_and_rows_without_gold():
    assert scoring.cohen_kappa()(scored(*TABLE, *UNSCORED)) == pytest.approx(0.4)


def test_accuracy_on_a_known_table_ignores_abstentions_and_rows_without_gold():
    assert scoring.gold_accuracy()(scored(*UNSCORED, *TABLE)) == pytest.approx(0.7)


@pytest.mark.parametrize("rows", [
    [],
    [("live", "abstain"), ("", "dead")],
    [("live", "live"), ("live", "live")],
], ids=["no-rows", "nothing-scored", "one-class"])
def test_kappa_is_undefined_without_two_classes(rows):
    assert math.isnan(scoring.cohen_kappa()(scored(*rows)))


def test_accuracy_is_undefined_with_nothing_scored():
    assert math.isnan(scoring.gold_accuracy()(scored(("live", "abstain"), ("", "dead"))))


def test_kappa_is_zero_not_undefined_when_each_side_has_its_own_single_class():
    assert scoring.cohen_kappa()(scored(("live", "dead"), ("live", "dead"))) == 0.0
