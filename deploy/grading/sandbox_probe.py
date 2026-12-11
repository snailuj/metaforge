# DEPRECATED (grade mode retired 2026-12): feeds grade mode, whose views were deleted. Replaced by: nothing; grade mode was retired by the user.
"""Runs INSIDE the transient sandbox started by deploy/grading/check-sandbox.sh.

Prints one line per probe, "can:<name>" or "cannot:<name>"; the caller asserts which
of those the sandbox should allow. Reads GRADING_DATA_DIR / GRADING_DATA_GIT_ROOT as
the unit would, plus PROBE_CODE_DIR, PROBE_MAIN_GIT and PROBE_OUTSIDE_PID (set by the checker).
"""
import os
import subprocess
import sys
import traceback
from pathlib import Path


def writable(path: str) -> bool:
    try:
        with open(path, "w") as f:
            f.write("probe")
        os.unlink(path)
        return True
    except OSError:
        return False


def say(ok: bool, name: str) -> None:
    print(f"{'can' if ok else 'cannot'}:{name}", flush=True)


def commit_count(root: str) -> int:
    out = subprocess.run(["git", "-C", root, "rev-list", "--count", "HEAD"],
                         check=True, capture_output=True, text=True).stdout
    return int(out)


def main() -> int:
    code = os.environ["PROBE_CODE_DIR"]
    git_root = os.environ["GRADING_DATA_GIT_ROOT"]
    data_dir = Path(os.environ["GRADING_DATA_DIR"])

    try:
        from grading_sidecar.app import create_app
        from grading_sidecar.autocommit import autocommit_once
        create_app()
        say(True, "create-app")
    except Exception:
        traceback.print_exc()
        say(False, "create-app")
        return 0

    say(writable(f"{code}/deploy/.mf-probe"), "write-code")
    say(writable(f"{os.environ['PROBE_MAIN_GIT']}/.mf-probe"), "write-main-git")
    say(os.path.exists("/home/agent/.ssh"), "see-ssh")

    # An agent-owned process started OUTSIDE this sandbox: if we run as the same uid,
    # /proc/<pid>/root is its (unsandboxed) filesystem view, with its write access.
    outside = os.environ.get("PROBE_OUTSIDE_PID")
    if outside:
        say(writable(f"/proc/{outside}/root{code}/deploy/.mf-probe-proc"), "write-via-proc-root")

    secret = os.environ.get("GRADING_SECRET_FILE")
    try:
        say(bool(secret) and bool(Path(secret).read_text().strip()), "read-secret")
    except OSError:
        say(False, "read-secret")

    before = commit_count(git_root)
    with open(data_dir / "sandbox_probe_provisional.jsonl", "a", encoding="utf-8") as f:
        f.write('{"probe": true}\n')
    say(True, "write-data")
    autocommit_once(git_root, "data-pipeline/grading/")
    say(commit_count(git_root) == before + 1, "autocommit")
    return 0


if __name__ == "__main__":
    sys.exit(main())
