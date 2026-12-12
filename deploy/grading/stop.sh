#!/usr/bin/env bash
# DEPRECATED (grade mode retired 2026-12): feeds grade mode, whose views were deleted. Replaced by: nothing; grade mode was retired by the user.
# Stop and disable the retired grading sidecar. Run once, as root, on the staging host
# from the .worktrees/next checkout:  sudo deploy/grading/stop.sh
# Idempotent. Refuses while the data clone holds uncommitted verdicts. Keeps the unit
# file, Caddy routes, data clone, user and venv. Running deploy/grading/deploy.sh
# afterwards starts the service again.
set -euo pipefail

UNIT=metaforge-grading.service

log() { echo "[stop] $*"; }
die() { echo "[stop] ERROR: $*" >&2; exit 1; }

# STOP_ALLOW_NONROOT is for test-stop.sh, which stubs systemctl.
if [ "$(id -u)" -ne 0 ] && [ "${STOP_ALLOW_NONROOT:-0}" != 1 ]; then
    die "run as root: sudo deploy/grading/stop.sh"
fi

# Called as VAR="$(unit_prop X)" || die ..., because a failure inside a command
# substitution would otherwise stop the script without a word under set -e.
unit_prop() { systemctl show -p "$1" --value "$UNIT"; }
show_failed() { die "systemctl show -p $1 ${UNIT} failed; cannot read the unit"; }

log "checking ${UNIT}"
LOAD_STATE="$(unit_prop LoadState)" || show_failed LoadState
if [ "$LOAD_STATE" = not-found ]; then
    log "${UNIT} is not installed; nothing to stop"
    exit 0
fi

# is-active and is-enabled exit non-zero for the states we test for, so read the text.
state_active()  { systemctl is-active "$UNIT" 2>/dev/null || true; }
state_enabled() { systemctl is-enabled "$UNIT" 2>/dev/null || true; }
is_running() { case "$(state_active)" in active|activating|reloading|deactivating) return 0 ;; *) return 1 ;; esac; }
# A masked unit cannot start either, so it counts as done as much as a disabled one.
cannot_start() { case "$(state_enabled)" in disabled|masked|masked-runtime) return 0 ;; *) return 1 ;; esac; }

log "state: active=$(state_active) enabled=$(state_enabled)"
if ! is_running && cannot_start; then
    log "already stopped and $(state_enabled); nothing to do"
    exit 0
fi

# The unit names its data clone; read it from there so a moved clone is still found.
UNIT_ENV="$(unit_prop Environment)" || show_failed Environment
CLONE="$(printf '%s\n' "$UNIT_ENV" | tr ' ' '\n' | sed -n 's/^GRADING_DATA_GIT_ROOT=//p' | head -n 1)"
[ -n "$CLONE" ] || die "GRADING_DATA_GIT_ROOT is not set in ${UNIT}'s environment; cannot check the data clone"
[ -d "$CLONE" ] || die "data clone ${CLONE} does not exist"
SVC_USER="$(unit_prop User)" || show_failed User
SVC_USER="${SVC_USER:-metaforge-grading}"
log "data clone: ${CLONE}"

# The clone belongs to the sidecar user, so root needs safe.directory to read it.
# --no-optional-locks keeps this check from writing to the clone.
DIRTY="$(git -c "safe.directory=${CLONE}" --no-optional-locks -C "$CLONE" status --porcelain)" \
    || die "git status failed in ${CLONE}"
if [ -n "$DIRTY" ]; then
    echo "$DIRTY" >&2
    die "${CLONE} has uncommitted verdicts (listed above); not stopping. Wait for the next auto-commit (every 15 minutes) or commit now:
  sudo -u ${SVC_USER} git -C ${CLONE} add -A && sudo -u ${SVC_USER} git -C ${CLONE} commit -m 'wip(grading): final verdicts'
Then run this script again."
fi
log "data clone is clean"

log "systemctl disable --now ${UNIT}"
systemctl disable --now "$UNIT"

if is_running; then die "${UNIT} is still active after disable --now (state: $(state_active))"; fi
cannot_start || die "${UNIT} is not disabled after disable --now (state: $(state_enabled))"
log "verified: inactive and $(state_enabled)"

log "kept: unit file, Caddy routes, data clone ${CLONE}, user and venv"
log "/api/grading/* now answers 502 from Caddy"
log "running deploy/grading/deploy.sh would start the service again"
