"""Reply to live / dead / abstain, the Inspect scorer, and its two metrics.

The parse is ported from the July run's client (lib/openai_client._loads_lenient)
and judge_stage2.parse_verdict. An abstention is never counted as a verdict.
"""
from __future__ import annotations

import json
import logging
import re

from inspect_ai.scorer import SampleScore, Score, metric, scorer
from sklearn.metrics import cohen_kappa_score

log = logging.getLogger(__name__)

VERDICTS = ("dead", "live")
ABSTAIN = "abstain"
_FENCE = re.compile(r"^\s*```(?:json)?\s*|\s*```\s*$", re.IGNORECASE)


def _loads_lenient(text: str):
    """The first JSON value in `text`, tolerating fences and surrounding prose."""
    stripped = _FENCE.sub("", _FENCE.sub("", text.strip())).strip()
    try:
        return json.loads(stripped)
    except json.JSONDecodeError:
        starts = [i for i in (stripped.find("{"), stripped.find("[")) if i >= 0]
        if not starts:
            raise
        return json.JSONDecoder().raw_decode(stripped, min(starts))[0]


def verdict_of(reply: str) -> str:
    try:
        raw = _loads_lenient(reply)
    except json.JSONDecodeError:
        log.warning("abstain: no JSON in reply %r", reply[:200])
        return ABSTAIN
    verdict = raw.get("verdict") if isinstance(raw, dict) else None
    if isinstance(verdict, str) and verdict.strip().lower() in VERDICTS:
        return verdict.strip().lower()
    log.warning("abstain: unparseable verdict %r", raw)
    return ABSTAIN


# Inspect reads the annotation: without list[SampleScore] a metric is handed bare Scores.
def _gold_and_pred(scores: list[SampleScore]) -> tuple[list[str], list[str]]:
    rows = [(s.score.metadata["gold"], s.score.value) for s in scores]
    rows = [(g, p) for g, p in rows if g in VERDICTS and p in VERDICTS]
    return [g for g, _ in rows], [p for _, p in rows]


@metric
def cohen_kappa():
    def compute(scores: list[SampleScore]) -> float:
        gold, pred = _gold_and_pred(scores)
        if not gold:
            return float("nan")
        # sklearn itself gives NaN when both sides hold the same single class.
        return float(cohen_kappa_score(gold, pred, labels=list(VERDICTS)))
    return compute


@metric
def gold_accuracy():
    def compute(scores: list[SampleScore]) -> float:
        gold, pred = _gold_and_pred(scores)
        if not gold:
            return float("nan")
        return sum(g == p for g, p in zip(gold, pred)) / len(gold)
    return compute


@scorer(metrics=[cohen_kappa(), gold_accuracy()])
def liveness():
    async def score(state, target) -> Score:
        verdict = verdict_of(state.output.completion)
        return Score(value=verdict, answer=verdict, metadata={"gold": target.text})
    return score
