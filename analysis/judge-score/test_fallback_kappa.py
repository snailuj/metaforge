"""Guards: the fallback figure compares each saved judge verdict with the gold
verdict for the same chain, and never scores a chain the judge was shown as an
example."""
import pytest

import fallback_kappa


def _gold(sig, y_live, topic):
    return {"chain_signature": sig, "y_live": y_live, "topic_synset_id": topic}


def _edge(sig, verdict):
    return {"chain_signature": sig, "judge_verdict": verdict}


# Hand-counted: gold dead/judge dead 3, dead/live 1, live/dead 2, live/live 4.
# Observed agreement 0.7; chance 0.4*0.5 + 0.6*0.5 = 0.5; kappa 0.2/0.5 = 0.4.
PAIRS = [(0, "dead")] * 3 + [(0, "live")] + [(1, "dead")] * 2 + [(1, "live")] * 4
TOPICS = ["t1", "t1", "t2", "t2", "t3", "t3", "t4", "t4", "t5", "t5"]


def _staged():
    gold = [_gold(f"s{i}", y, TOPICS[i]) for i, (y, _) in enumerate(PAIRS)]
    edges = [_edge(f"s{i}", v) for i, (_, v) in enumerate(PAIRS)]
    gold += [_gold("shown", 1, "t9"), _gold("never-judged", 0, "t8")]
    edges += [_edge("shown", "live"), _edge("never-graded", "dead")]
    return gold, edges[::-1]


def test_kappa_over_the_shared_chains():
    gold, edges = _staged()
    got = fallback_kappa.overlap_kappa(gold, edges, exclude_signatures={"shown"})
    assert got["n"] == 10
    assert got["topics"] == 5
    assert got["confusion"] == [[3, 1], [2, 4]]
    assert got["kappa"] == pytest.approx(0.4)
    assert got["excluded"] == 1


def test_an_unreadable_verdict_is_not_counted_as_dead():
    with pytest.raises(KeyError):
        fallback_kappa.overlap_kappa([_gold("a", 0, "t")], [_edge("a", "maybe")],
                                     exclude_signatures=set())


def test_no_shared_chains_is_an_error_not_a_score():
    with pytest.raises(ValueError, match="no chain has both"):
        fallback_kappa.overlap_kappa([_gold("a", 0, "t")], [_edge("b", "dead")],
                                     exclude_signatures=set())
