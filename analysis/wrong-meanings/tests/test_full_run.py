"""The full run asks for exactly what has no answer, and never mixes up replies."""
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import full_run  # noqa: E402
import sense_chooser as sc  # noqa: E402

SENSES = [{"synset_id": s, "pos": "n", "definition": f"d{s}"} for s in ("11", "12")]


def steps(n):
    return [{"index": 1, "phrase": f"p{k}", "head": f"p{k}", "gloss": "g", "chain": ["t", f"p{k}"],
             "senses": SENSES} for k in range(n)]


def reply(folder, name, rows):
    (folder / f"{name}.reply.json").write_text(json.dumps(rows))


def test_first_call_writes_every_batch_and_asks_for_it(tmp_path):
    cache, pending = full_run.advance(steps(5), tmp_path, batch_chains=2)
    assert pending == ["r1_001", "r1_002", "r1_003"] and cache == {}
    assert (tmp_path / "r1_001.txt").read_text() == sc.build_prompt(steps(5)[:2])


def test_a_partial_set_of_replies_leaves_only_the_rest(tmp_path):
    full_run.advance(steps(4), tmp_path, batch_chains=2)
    reply(tmp_path, "r1_002", [{"step": 1, "sense": 1}, {"step": 2, "sense": 0}])
    cache, pending = full_run.advance(steps(4), tmp_path, batch_chains=2)
    assert pending == ["r1_001"]
    key = [sc._key(s, full_run.MODEL) for s in steps(4)]
    assert cache == {key[2]: "11", key[3]: None}


def test_unusable_answers_go_into_a_second_round_then_stop(tmp_path):
    full_run.advance(steps(2), tmp_path, batch_chains=2)
    reply(tmp_path, "r1_001", [{"step": 1, "sense": 2}, {"step": 2, "sense": 9}])
    _, pending = full_run.advance(steps(2), tmp_path, batch_chains=2)
    assert pending == ["r2_001"]
    assert (tmp_path / "r2_001.txt").read_text() == sc.build_prompt(steps(2)[1:])
    reply(tmp_path, "r2_001", [{"step": 1, "sense": 9}])
    cache, pending = full_run.advance(steps(2), tmp_path, batch_chains=2)
    assert pending == [] and list(cache.values()) == ["12"]


def test_a_reply_that_is_not_a_list_counts_as_unanswered(tmp_path):
    full_run.advance(steps(1), tmp_path)
    (tmp_path / "r1_001.reply.json").write_text("Here you go: [")
    assert full_run.advance(steps(1), tmp_path)[1] == ["r1_001"]


def test_replies_to_other_prompts_are_refused(tmp_path):
    full_run.advance(steps(2), tmp_path)
    with pytest.raises(SystemExit):
        full_run.advance(steps(3), tmp_path)


def test_labelled_steps_get_the_ids_the_labels_use_and_none_may_be_missing():
    chain = {"chain_signature": "s", "chain": [{"synset_id": x} for x in ("1", "2", None)]}
    want = full_run.h("item", "s", "2")[:12]
    assert [(r["id"], r["synset_id"]) for r in full_run.labelled_picks([chain], {want})] == [(want, None)]
    with pytest.raises(SystemExit):
        full_run.labelled_picks([chain], {want, "other"})
