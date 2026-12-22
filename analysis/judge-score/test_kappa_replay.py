"""Guards: a replay counts as reproducing a saved result only when the kappa,
the confusion matrix and the number of unscored items all agree with it."""
import pytest

import kappa_replay

SAVED = {"kappa": 0.3346851, "confusion": [[156, 89], [96, 223]], "n_abstain": 1}


def test_matching_replay_is_reproduced():
    assert kappa_replay.matches_saved(dict(SAVED), SAVED, misses=1)


@pytest.mark.parametrize("change, misses", [
    ({"kappa": 0.3356851}, 1),
    ({"confusion": [[157, 88], [96, 223]]}, 1),
    ({"kappa": None}, 1),
    ({}, 2),
    ({}, 0),
], ids=["kappa", "confusion", "no-kappa", "extra-miss", "fewer-misses"])
def test_any_difference_is_not_reproduced(change, misses):
    assert not kappa_replay.matches_saved({**SAVED, **change}, SAVED, misses=misses)
