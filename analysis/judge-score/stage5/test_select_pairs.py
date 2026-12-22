"""Guards for the Stage 5 pick: no pair anyone has labelled, nothing shown as
an example, one pair per topic, and the same seed always gives the same 60."""
import collections
import json
from pathlib import Path

import pytest

import select_pairs as sp

DATA = Path(__file__).resolve().parent.parent / "data"


def _row(sig, topic, tid, vehicle, vid):
    steps = [{"phrase": topic, "head": topic, "synset_id": tid},
             {"phrase": "middle step", "head": "step", "synset_id": "900"},
             {"phrase": vehicle, "head": vehicle, "synset_id": vid}]
    return {"chain_signature": sig, "topic": topic, "topic_synset_id": tid,
            "vehicle": vehicle, "vehicle_synset_id": vid, "chain": steps}


def _pool():
    # Three sources, topics t0..t9 spread across them, two chains per topic.
    pool = []
    for i in range(10):
        src = sp.SOURCES[i % 3]
        for j in range(2):
            pool.append((src, _row(f"s{i}{j}", f"word{i}", f"t{i}", f"veh{i}{j}", f"v{i}{j}")))
    return pool


def test_labelled_signature_is_never_eligible():
    pool = _pool()
    rows, _ = sp.eligible(pool, labelled_sigs={"s00"}, labelled_pairs=set(), example_pairs=set())
    sigs = {r["chain_signature"] for _, r in rows}
    assert "s01" in sigs  # clean twin from the same topic stays
    assert "s00" not in sigs


def test_labelled_word_pair_ids_exclude_other_chains_of_that_pair():
    pool = _pool() + [("curated_v2", _row("dup", "word1", "t1", "veh10", "v10"))]
    rows, counts = sp.eligible(pool, labelled_sigs={"s10"}, labelled_pairs={("t1", "v10")},
                               example_pairs=set())
    sigs = {r["chain_signature"] for _, r in rows}
    assert "dup" not in sigs and "s10" not in sigs
    assert "s11" in sigs
    assert counts["same_pair_as_labelled"] == 1


def test_chain_without_word_ids_is_excluded_and_never_matches_a_pair():
    pool = _pool() + [("spike_r1_v2", _row("vec", "ideas", None, "seeds", None))]
    rows, counts = sp.eligible(pool, set(), labelled_pairs={(None, None)}, example_pairs=set())
    assert "vec" not in {r["chain_signature"] for _, r in rows}
    assert counts["no_word_id"] == 1 and "same_pair_as_labelled" not in counts
    assert counts["eligible"] == 20


def test_example_word_pair_is_excluded_in_any_case():
    pool = _pool() + [("curated_v2", _row("ex", "Anger", "t99", "Fire", "v99"))]
    rows, counts = sp.eligible(pool, set(), set(), example_pairs={("anger", "fire")})
    assert "ex" not in {r["chain_signature"] for _, r in rows}
    assert counts["in_example_block"] == 1
    rows2, _ = sp.eligible(pool, set(), set(), example_pairs=set())
    assert "ex" in {r["chain_signature"] for _, r in rows2}


def test_quotas_follow_unlabelled_counts_and_sum_to_n():
    q = sp.quotas({"curated_v2": 439, "spike_r1_v2": 174, "spike_r2_v2": 1734}, 60)
    assert sum(q.values()) == 60
    # 60 * share = 11.22, 4.45, 44.33 -> largest remainder gives 11, 5, 44
    assert q == {"curated_v2": 11, "spike_r1_v2": 5, "spike_r2_v2": 44}
    # An exact tie in remainders goes to the larger source.
    assert sp.quotas({"curated_v2": 437, "spike_r1_v2": 171, "spike_r2_v2": 1729}, 60) == \
        {"curated_v2": 11, "spike_r1_v2": 4, "spike_r2_v2": 45}
    assert sp.quotas({"curated_v2": 1, "spike_r1_v2": 1, "spike_r2_v2": 1}, 3) == \
        {"curated_v2": 1, "spike_r1_v2": 1, "spike_r2_v2": 1}


def test_pick_takes_one_per_topic_id_and_word_and_meets_quota():
    pool = _pool()
    # t0b shares the word "word0" with t0. Curated holds t0, t3, t6, t9 and a
    # quota of 4 takes all of them, so spike_r2_v2 must skip t0b.
    pool += [("spike_r2_v2", _row("same-word", "word0", "t0b", "vehX", "vX"))]
    rows, _ = sp.eligible(pool, set(), set(), set())
    quota = {"curated_v2": 4, "spike_r1_v2": 3, "spike_r2_v2": 3}
    picked = sp.pick(rows, quota, seed=20261222)
    assert collections.Counter(src for src, _ in picked) == quota
    ids = [r["topic_synset_id"] for _, r in picked]
    words = [r["topic"].lower() for _, r in picked]
    assert len(set(ids)) == len(ids) and len(set(words)) == len(words)
    assert {r["topic_synset_id"] for s, r in picked if s == "spike_r2_v2"} == {"t2", "t5", "t8"}
    with pytest.raises(ValueError):
        sp.pick(rows, {**quota, "spike_r2_v2": 4}, seed=20261222)


def test_pick_is_fixed_by_seed_and_ignores_input_order():
    rows, _ = sp.eligible(_pool(), set(), set(), set())
    quota = {"curated_v2": 2, "spike_r1_v2": 2, "spike_r2_v2": 2}
    a = [r["chain_signature"] for _, r in sp.pick(rows, quota, seed=20261222)]
    b = [r["chain_signature"] for _, r in sp.pick(list(reversed(rows)), quota, seed=20261222)]
    assert a == b
    others = {tuple(r["chain_signature"] for _, r in sp.pick(rows, quota, seed=s)) for s in range(20)}
    assert len(others) > 1  # the seed matters


def test_pick_refuses_a_quota_it_cannot_meet():
    rows, _ = sp.eligible(_pool(), set(), set(), set())
    with pytest.raises(ValueError):
        sp.pick(rows, {"curated_v2": 9, "spike_r1_v2": 0, "spike_r2_v2": 0}, seed=1)


def test_record_carries_what_the_grader_saw_and_no_verdict():
    row = _row("sig", "longing", "1", "drought", "2")
    glosses = {"1": {"pos": "n", "definition": "a desire"}, "900": {"pos": "n", "definition": "a step"}}
    rec = sp.to_record("curated_v2", row, glosses, geometry_sigs={"sig"})
    assert rec["topic"]["meaning"] == "a desire"
    assert rec["vehicle"]["meaning"] is None  # no saved meaning: shown as missing
    assert [s["phrase"] for s in rec["chain"]] == ["longing", "middle step", "drought"]
    assert rec["chain"][1]["meaning"] == "a step"
    assert rec["families"]["Path-Geometry"] is True
    assert rec["families"]["Cascade-Baseline"] is False
    flat = json.dumps(rec)
    for word in ("verdict", "label", "judge", "metaphor", "y_live"):
        assert word not in flat


@pytest.mark.skipif(not (DATA / "stage5_pairs.jsonl").exists(), reason="selection not written yet")
def test_committed_selection_matches_a_fresh_run():
    committed = (DATA / "stage5_pairs.jsonl").read_text()
    fresh, _ = sp.build()
    assert committed == fresh
