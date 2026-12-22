"""Guards: every judge call the harness would make becomes one sample holding
that call's prompt, gold label and provenance, and nothing else becomes one."""
import json

import pytest

import export_samples


def build_prompt(few_shot, item):
    return f"{'+'.join(e['chain_signature'] for e in few_shot)}|{item['chain_signature']}\n"


class Harness:
    """Stands in for judge_harness.run_axis: two repeats, one call per row."""

    def run_axis(self, rows, judge, axis_key, *, checkpoint_fn, **config):
        assert (axis_key, config) == ("y_live", {"k_shot": 6, "n_repeats": 5, "seed": 0})
        for rep, shown in enumerate(("ex-1", "ex-2")):
            for item in rows:
                judge([{"chain_signature": shown}], item)
            checkpoint_fn({})


def row(signature, topic, y_live):
    return {"chain_signature": signature, "topic_synset_id": topic, "y_live": y_live}


def test_june_samples_are_the_harness_calls_in_order():
    samples = export_samples.june_samples(
        Harness(), build_prompt, "cleaned",
        [row("s-a", 72810, 1), row("s-b", "13309", 0)], {"s-b"})
    assert samples == [
        {"id": "0:s-a", "input": "ex-1|s-a\n", "target": "live", "metadata": {
            "chain_signature": "s-a", "topic": "72810", "run": "cleaned", "rep": 0,
            "frozen": False}},
        {"id": "0:s-b", "input": "ex-1|s-b\n", "target": "dead", "metadata": {
            "chain_signature": "s-b", "topic": "13309", "run": "cleaned", "rep": 0,
            "frozen": True}},
        {"id": "1:s-a", "input": "ex-2|s-a\n", "target": "live", "metadata": {
            "chain_signature": "s-a", "topic": "72810", "run": "cleaned", "rep": 1,
            "frozen": False}},
        {"id": "1:s-b", "input": "ex-2|s-b\n", "target": "dead", "metadata": {
            "chain_signature": "s-b", "topic": "13309", "run": "cleaned", "rep": 1,
            "frozen": True}},
    ]


def test_harvest_samples_cover_saved_edges_with_gold_only_for_unshown_pairs():
    chains = [{"chain_signature": s, "topic_synset_id": t}
              for s, t in (("s-gold", "1"), ("s-unsaved", "2"), ("s-shown", "3"),
                           ("s-dead", "4"), ("s-plain", "5"))]
    samples = export_samples.harvest_samples(
        chains, {"s-gold", "s-shown", "s-dead", "s-plain"}, build_prompt,
        [{"chain_signature": "s-shown"}], {"s-gold": 1, "s-shown": 1, "s-dead": 0},
        {"s-dead"})
    assert [(s["id"], s["input"], s["target"], s["metadata"]["frozen"],
             s["metadata"]["few_shot"]) for s in samples] == [
        ("0:s-gold", "s-shown|s-gold\n", "live", False, False),
        ("0:s-shown", "s-shown|s-shown\n", "", False, True),
        ("0:s-dead", "s-shown|s-dead\n", "dead", True, False),
        ("0:s-plain", "s-shown|s-plain\n", "", False, False),
    ]
    assert samples[0]["metadata"] == {
        "chain_signature": "s-gold", "topic": "1", "run": "r1", "rep": 0,
        "frozen": False, "few_shot": False}


def test_a_saved_edge_with_no_chain_is_an_error():
    with pytest.raises(ValueError, match="s-lost"):
        export_samples.harvest_samples(
            [{"chain_signature": "s-a", "topic_synset_id": "1"}], {"s-a", "s-lost"},
            build_prompt, [], {}, set())


def test_written_samples_refuse_a_repeated_id(tmp_path):
    path = tmp_path / "s.jsonl"
    export_samples.write_samples(path, [{"id": "a", "input": "x\n"}, {"id": "b", "input": "y"}])
    assert [json.loads(line) for line in path.read_text().splitlines()] == [
        {"id": "a", "input": "x\n"}, {"id": "b", "input": "y"}]
    with pytest.raises(ValueError, match="repeated"):
        export_samples.write_samples(path, [{"id": "a"}, {"id": "a"}])
