"""Guards: each task sends the saved prompt untouched, scores the reply against
the gold label, and turns only a missing saved reply into an abstention."""
import hashlib
import json

import pytest
from inspect_ai import eval as inspect_eval
from inspect_ai.log import read_eval_log

import cache_only
import replay_provider  # noqa: F401  (registers replay/)
import tasks

CALLS = [  # id, prompt, gold, saved verdict (None = never saved)
    ("0:sig-a", "  first prompt\n", "live", "dead"),
    ("1:sig-a", "second prompt", "dead", "dead"),
    ("0:sig-b", "third prompt", "live", "live"),
    ("0:sig-c", "unsaved prompt", "dead", None),
    ("0:sig-d", "ungraded prompt", "", "live"),
]


@pytest.fixture
def run(tmp_path, monkeypatch):
    for owner, name in cache_only.NETWORK_ENTRY_POINTS:
        monkeypatch.setattr(owner, name, getattr(owner, name))  # restored after
    cache_only.block_network()
    samples = tmp_path / "samples.jsonl"
    samples.write_text("".join(json.dumps(
        {"id": i, "input": prompt, "target": gold,
         "metadata": {"chain_signature": i.split(":")[1], "rep": int(i.split(":")[0])}})
        + "\n" for i, prompt, gold, _ in CALLS))
    replies = tmp_path / "replies.jsonl"
    replies.write_text("".join(json.dumps(
        {"key": hashlib.sha256(f"m/x\0{prompt}".encode()).hexdigest(),
         "raw": {"verdict": verdict}}) + "\n"
        for _, prompt, _, verdict in CALLS if verdict))

    def go(task):
        [log] = inspect_eval(task(samples=str(samples)), model="replay/m/x",
                             model_args={"cache": str(replies)},
                             log_dir=str(tmp_path / "logs"), display="none")
        return read_eval_log(log.location)
    return go


@pytest.mark.parametrize("task", [tasks.june_old, tasks.june_cleaned, tasks.harvest_r1])
def test_task_scores_every_sample_against_its_gold(run, task):
    log = run(task)
    assert log.status == "success", log.error
    got = {s.id: (s.input, s.target, s.scores["liveness"].value,
                  s.metadata["chain_signature"], s.metadata["rep"])
           for s in log.samples}
    assert got == {
        "0:sig-a": ("  first prompt\n", "live", "dead", "sig-a", 0),
        "1:sig-a": ("second prompt", "dead", "dead", "sig-a", 1),
        "0:sig-b": ("third prompt", "live", "live", "sig-b", 0),
        "0:sig-c": ("unsaved prompt", "dead", "abstain", "sig-c", 0),
        "0:sig-d": ("ungraded prompt", "", "live", "sig-d", 0),
    }
    assert [s.id for s in log.samples if s.metadata.get("cache_miss")] == ["0:sig-c"]
    metrics = log.results.scores[0].metrics
    # Scored: (live,dead), (dead,dead), (live,live). Agreement 2/3, chance
    # 1/3 x 2/3 + 2/3 x 1/3 = 4/9, so kappa (2/3 - 4/9) / (5/9) = 0.4.
    assert metrics["cohen_kappa"].value == pytest.approx(0.4)
    assert metrics["gold_accuracy"].value == pytest.approx(2 / 3)


def test_an_error_other_than_a_miss_is_not_an_abstention(run, tmp_path, monkeypatch):
    async def broken(*args, **kwargs):
        raise KeyError("not a miss")
    monkeypatch.setattr(replay_provider.ReplayAPI, "generate", broken)
    assert run(tasks.june_old).status == "error"
