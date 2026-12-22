"""The liveness judge as Inspect tasks: june_old, june_cleaned and harvest_r1.

Each takes `samples`, a JSONL written by export_samples.py from the pinned
harness. A sample's input is the whole prompt the harness built (persona,
examples and item), sent as one user message as the July client sent it.
"""
from __future__ import annotations

import json
import logging
import sys
from pathlib import Path

from inspect_ai import Epochs, Task, task
from inspect_ai.dataset import MemoryDataset, Sample
from inspect_ai.solver import solver

sys.path.insert(0, str(Path(__file__).resolve().parent))  # sibling modules

from replay_provider import CacheMiss  # noqa: E402
from scoring import liveness  # noqa: E402

log = logging.getLogger(__name__)


def load_samples(path: str) -> MemoryDataset:
    with open(path, encoding="utf-8") as fh:
        records = [json.loads(line) for line in fh if line.strip()]
    if not records:
        raise ValueError(f"no samples in {path}")
    log.info("loaded %d samples from %s", len(records), path)
    return MemoryDataset([Sample(**record) for record in records])


@solver
def judge_call():
    """One generate() call. A replay with no saved reply is an abstention, as the
    harness treated the run's one failed call; every other error stays an error."""
    async def solve(state, generate):
        try:
            return await generate(state)
        except CacheMiss as exc:
            log.warning("abstain: no saved reply for %s (%s)", state.sample_id, exc)
            state.metadata["cache_miss"] = True
            return state
    return solve


def _liveness_task(samples: str) -> Task:
    # The default "mean" reducer turns "live"/"dead" into 0.0 before the metrics
    # see them; "mode" of one epoch passes the verdict through.
    return Task(dataset=load_samples(samples), solver=judge_call(), scorer=liveness(),
                epochs=Epochs(1, "mode"))


@task
def june_old(samples: str) -> Task:
    return _liveness_task(samples)


@task
def june_cleaned(samples: str) -> Task:
    return _liveness_task(samples)


@task
def harvest_r1(samples: str) -> Task:
    return _liveness_task(samples)
