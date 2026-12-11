"""Grade-Mode-Deprecated: every file that feeds grade mode carries a deprecation note.

The rule: a file that feeds the retired grade mode says so in its first lines, and a
new file under the sidecar or its deploy directory cannot appear without saying so
too. models.py is the one exception: chain generation imports it, so it carries a
shared note instead.
"""
from __future__ import annotations

from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
MARKER = "DEPRECATED (grade mode retired 2026-12)"
SHARED_MARKER = "SHARED (not deprecated: chain generation imports this)"
HEAD_LINES = 12

# Feeders outside the two scanned directories.
NAMED_FEEDERS = [
    "data-pipeline/scripts/export_chain_geometry.py",
    "data-pipeline/scripts/export_chain_glosses.py",
    "data-pipeline/scripts/build_sense_candidates.py",
    "data-pipeline/scripts/build_next_round_prompt.py",
    "data-pipeline/grading/README.md",
    "deploy/lib/grading-host.sh",
    "deploy/lib/test-grading-host.sh",
    "deploy/staging/metaforge-staging.caddy",
]
SHARED = {"data-pipeline/grading_sidecar/models.py"}
SCANNED_DIRS = ["data-pipeline/grading_sidecar", "deploy/grading"]
# Generated or comment-hostile files, and the sidecar's own tests (conftest carries the note).
SKIP_NAMES = {"requirements.lock", "requirements-dev.txt", "requirements.in"}
NOTE_SUFFIXES = {".py", ".sh", ".service", ".md", ".example"}


def _scanned_files() -> list[str]:
    found = []
    for directory in SCANNED_DIRS:
        for path in sorted((REPO / directory).rglob("*")):
            rel = path.relative_to(REPO)
            if not path.is_file() or "__pycache__" in rel.parts or ".venv" in rel.parts:
                continue
            if path.name in SKIP_NAMES or path.suffix not in NOTE_SUFFIXES:
                continue
            if "tests" in rel.parts and path.name not in {"conftest.py"}:
                continue
            found.append(rel.as_posix())
    return found


def _head(rel: str) -> str:
    with open(REPO / rel, encoding="utf-8") as handle:
        return "".join(handle.readline() for _ in range(HEAD_LINES))


def _feeders() -> list[str]:
    return sorted(set(_scanned_files()) | set(NAMED_FEEDERS))


def test_scan_reaches_the_known_files():
    """The scan is not vacuous: it sees the sidecar app and the deploy script."""
    found = set(_feeders())
    assert "data-pipeline/grading_sidecar/app.py" in found
    assert "data-pipeline/grading_sidecar/routes/walk.py" in found
    assert "deploy/grading/deploy.sh" in found
    assert len(found) >= 40


@pytest.mark.parametrize("rel", [f for f in _feeders() if f not in SHARED])
def test_every_feeder_has_a_deprecation_note(rel):
    assert MARKER in _head(rel), f"{rel} feeds grade mode but has no '{MARKER}' note in its first {HEAD_LINES} lines"


@pytest.mark.parametrize("rel", sorted(SHARED))
def test_shared_module_is_marked_shared_not_deprecated(rel):
    head = _head(rel)
    assert SHARED_MARKER in head
    assert MARKER not in head
