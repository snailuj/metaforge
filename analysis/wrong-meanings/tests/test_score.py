import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from score import paired_bootstrap, rates  # noqa: E402

ROWS = [{"topic": "t1", "before": False, "after": True}, {"topic": "t1", "before": True, "after": True},
        {"topic": "t2", "before": True, "after": False}, {"topic": "t2", "before": True, "after": True}]


def test_rates_count_picks_chains_and_the_right_picks_that_stay_right():
    r = rates(ROWS)
    assert r["picks_before"] == 0.25 and r["picks_after"] == 0.25
    assert r["chains_before"] == r["chains_after"] == 0.5
    assert r["kept_right"] == pytest.approx(2 / 3)


def test_the_bootstrap_draws_whole_topics_and_repeats_exactly():
    same = [{"topic": f"t{i}", "before": False, "after": True} for i in range(20)]
    got = paired_bootstrap(same, n=200)
    assert got["picks_drop"] == [1.0, 1.0]
    assert paired_bootstrap(ROWS, n=200) == paired_bootstrap(ROWS, n=200)


def test_an_interval_is_wider_when_errors_bunch_in_topics():
    def spread(rows):
        lo, hi = paired_bootstrap(rows, n=2000)["picks_before"]
        return hi - lo
    bunched = [{"topic": f"t{i}", "before": i % 2 == 0, "after": True}
               for i in range(20) for _ in range(4)]
    even = [{"topic": f"t{i}", "before": j % 2 == 0, "after": True}
            for i in range(20) for j in range(4)]
    assert spread(bunched) > spread(even) + 0.1


def test_the_bootstrap_keeps_each_drawn_topic_apart():
    rows = [{"topic": f"t{i}", "before": i >= 2, "after": True} for i in range(20)]
    lo, hi = paired_bootstrap(rows, n=500)["chains_before"]
    assert 0 <= lo < 0.1 < hi < 0.4
