"""Resolved-verdict loader for the grading corpus.

Reads the grading-tool JSONL (mixed judgement.v1 / judgement.v2), resolves
latest-wins (explicit ``supersedes_ts`` plus same-signature regrades), and
projects to the binary live/dead task the completion harness trains on.

The truth file is auto-committed by the live grading sidecar to the
``grading-live`` branch in ``.worktrees/next`` — NOT the main checkout's stale
copy (see CLAUDE.md deploy topology). ``DEFAULT_VERDICTS_PATH`` points there.
"""

import json
import logging
from pathlib import Path

log = logging.getLogger(__name__)

# Live sidecar auto-commits here; the main-checkout copy is stale (13 lines).
DEFAULT_VERDICTS_PATH = str(
    Path(__file__).resolve().parents[3]
    / "next" / "data-pipeline" / "grading" / "judgements_provisional.jsonl"
)

_LIVE, _DEAD = "live", "dead"


def _label_field(rec: dict):
    """v1 records carry ``label``; v2 records carry ``metaphor``."""
    return rec.get("label") if rec.get("schema_version") == "judgement.v1" else rec.get("metaphor")


def binary_label(rec: dict):
    """Map a verdict to ``'live'`` / ``'dead'`` / ``None`` (drops irrelevant/bad_path)."""
    value = _label_field(rec)
    return value if value in (_LIVE, _DEAD) else None


def load_verdicts(path: str) -> list[dict]:
    """Return resolved latest-wins verdicts from a JSONL file.

    Resolution: drop any record whose ``ts`` is named by another record's
    ``supersedes_ts``, then keep the latest ``ts`` per ``chain_signature``.
    Blank and malformed lines are skipped with a logged warning (the file is
    append-only and occasionally hand-edited).
    """
    rows: list[dict] = []
    malformed = 0
    with open(path, encoding="utf-8") as fh:
        for lineno, line in enumerate(fh, start=1):
            line = line.strip()
            if not line:
                continue
            try:
                rows.append(json.loads(line))
            except json.JSONDecodeError as exc:
                malformed += 1
                log.warning("skipping malformed verdict at %s:%d (%s)", path, lineno, exc)
    if malformed:
        log.warning("%d malformed verdict line(s) skipped in %s", malformed, path)

    superseded = {r["supersedes_ts"] for r in rows if r.get("supersedes_ts")}
    alive = [r for r in rows if r.get("ts") not in superseded]

    # ISO-8601 timestamps with a uniform offset sort lexically; latest wins per signature.
    by_sig: dict[str, dict] = {}
    for rec in sorted(alive, key=lambda r: r.get("ts", "")):
        by_sig[rec.get("chain_signature")] = rec
    return list(by_sig.values())


def usable_pairs(path: str = DEFAULT_VERDICTS_PATH) -> list[dict]:
    """Resolved verdicts restricted to the binary live/dead task.

    Each returned row carries the grouping + identity fields the feature
    extractor and CV harness rely on, plus ``y`` (1=live, 0=dead).
    """
    pairs: list[dict] = []
    for rec in load_verdicts(path):
        label = binary_label(rec)
        if label is None:
            continue
        pairs.append({
            "topic": rec.get("topic"),
            "topic_synset_id": rec.get("topic_synset_id"),
            "vehicle": rec.get("vehicle"),
            "vehicle_synset_id": rec.get("vehicle_synset_id"),
            "chain_signature": rec.get("chain_signature"),
            "label": label,
            "y": 1 if label == _LIVE else 0,
        })
    return pairs
