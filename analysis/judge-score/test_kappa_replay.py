"""Guards: a replay counts as reproducing a saved result only when the kappa,
the confusion matrix and the number of unscored items all agree with it."""
import json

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


def test_frozen_signatures_are_the_eval_cohort_only(tmp_path):
    walk = tmp_path / "guided_walk_provisional.jsonl"
    walk.write_text('{"chain_signature": "s-eval", "cohort": "eval"}\n'
                    '{"chain_signature": "s-train", "cohort": "train"}\n\n'
                    '{"chain_signature": "s-both", "cohort": "train"}\n'
                    '{"chain_signature": "s-both", "cohort": "eval"}\n'
                    '{"cohort": "eval"}\n')
    assert kappa_replay.frozen_signatures(walk) == {"s-eval", "s-both"}


def test_recorder_writes_one_row_per_call_with_repeat_and_abstention():
    def judge(few_shot, item):
        if item["chain_signature"] == "s-miss":
            raise LookupError("no saved reply")
        return 1 - item["y_live"]

    rows = []
    call, end_repeat = kappa_replay.recorder(judge, "cleaned", {"s-frozen"}, rows)
    frozen = {"chain_signature": "s-frozen", "topic_synset_id": 72810, "y_live": 0}
    miss = {"chain_signature": "s-miss", "topic_synset_id": "13309", "y_live": 1}
    assert call([], frozen) == 1
    end_repeat({})
    end_repeat({})
    with pytest.raises(LookupError):
        call([], miss)
    assert rows == [
        {"run": "cleaned", "rep": 0, "chain_signature": "s-frozen", "topic": "72810",
         "gold": 0, "pred": 1, "frozen": True},
        {"run": "cleaned", "rep": 2, "chain_signature": "s-miss", "topic": "13309",
         "gold": 1, "pred": None, "frozen": False},
    ]


# gold/pred calls whose confusion is [[2, 1], [1, 3]] and one abstention;
# kappa = (5/7 - 25/49) / (1 - 25/49) = 10/24.
CALLS = [{"gold": g, "pred": p} for g, p in
         [(0, 0), (0, 0), (0, 1), (1, 0), (1, 1), (1, 1), (1, 1), (1, None)]]
CALLS_SAVED = {"kappa": 10 / 24, "confusion": [[2, 1], [1, 3]], "n_abstain": 1}


def test_written_calls_that_total_the_saved_result_pass():
    assert kappa_replay.calls_match_saved(CALLS, CALLS_SAVED)


@pytest.mark.parametrize("rows", [
    CALLS[1:], CALLS[:-1], CALLS + [{"gold": 0, "pred": None}],
], ids=["lost-call", "lost-abstention", "extra-abstention"])
def test_written_calls_that_differ_from_the_saved_result_fail(rows):
    assert not kappa_replay.calls_match_saved(rows, CALLS_SAVED)


def test_write_jsonl_round_trips_and_replaces_the_file(tmp_path):
    path = tmp_path / "out.jsonl"
    path.write_text("stale\n")
    rows = [{"pred": None, "score": 0.25}, {"pred": 1, "score": 0.75}]
    kappa_replay.write_jsonl(path, rows)
    assert [json.loads(line) for line in path.read_text().splitlines()] == rows
    assert list(tmp_path.iterdir()) == [path]


def test_auc_rows_carry_the_listed_fields_in_gold_order():
    gold = [{"sig": "b", "topic_synset_id": 9, "y": 1},
            {"sig": "a", "topic_synset_id": "10", "y": 0}]
    assert kappa_replay.auc_rows(gold, [0.81, 0.27], {"a"}) == [
        {"chain_signature": "b", "topic": "9", "y": 1, "score": 0.81, "frozen": False},
        {"chain_signature": "a", "topic": "10", "y": 0, "score": 0.27, "frozen": True},
    ]
