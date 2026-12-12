#!/usr/bin/env bash
# DEPRECATED (grade mode retired 2026-12): feeds grade mode, whose views were deleted. Replaced by: nothing; grade mode was retired by the user.
# Tests stop.sh with stub systemctl and git on PATH:  deploy/grading/test-stop.sh
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
FAILS=0
ok()   { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; FAILS=$((FAILS + 1)); }

BIN="${T}/bin"; ST="${T}/state"; CLONE="${T}/clone"
mkdir -p "$BIN" "$ST" "$CLONE"

# The stub keeps its world in files under $ST: load (loaded|not-found), active,
# enabled, dirty (porcelain text), disable_sticky (1: disable leaves the unit active),
# show_fail (a property name whose `systemctl show` fails), git_fail (git status fails).
# Every call is appended to $ST/calls.
cat > "${BIN}/systemctl" <<'EOS'
#!/usr/bin/env bash
echo "systemctl $*" >> "${ST}/calls"
case "$1" in
    show)
        if [ -f "${ST}/show_fail" ] && [ "$3" = "$(cat "${ST}/show_fail")" ]; then
            echo "Failed to get properties: Access denied" >&2; exit 1
        fi
        case "$3" in
            LoadState) cat "${ST}/load" ;;
            User) echo metaforge-grading ;;
            Environment) echo "PYTHONPATH=/x GRADING_DATA_DIR=${CLONE}/data-pipeline/grading GRADING_DATA_GIT_ROOT=${CLONE}" ;;
        esac ;;
    is-active) cat "${ST}/active"; [ "$(cat "${ST}/active")" = active ] ;;
    is-enabled) cat "${ST}/enabled"; [ "$(cat "${ST}/enabled")" = enabled ] ;;
    disable)
        # A masked unit stays masked: disable does not unmask it.
        [ "$(cat "${ST}/enabled")" = masked ] || echo disabled > "${ST}/enabled"
        [ -f "${ST}/disable_sticky" ] || echo inactive > "${ST}/active" ;;
esac
exit 0
EOS
cat > "${BIN}/git" <<'EOS'
#!/usr/bin/env bash
echo "git $*" >> "${ST}/calls"
case " $* " in
    *" status "*)
        if [ -f "${ST}/git_fail" ]; then echo "fatal: not a git repository" >&2; exit 128; fi
        cat "${ST}/dirty" ;;
esac
exit 0
EOS
chmod +x "${BIN}/systemctl" "${BIN}/git"
export PATH="${BIN}:${PATH}" ST CLONE STOP_ALLOW_NONROOT=1

setup() { # <load> <active> <enabled> <dirty text>
    rm -f "${ST}"/*
    echo "$1" > "${ST}/load"; echo "$2" > "${ST}/active"; echo "$3" > "${ST}/enabled"
    printf '%s' "$4" > "${ST}/dirty"; : > "${ST}/calls"
}
RUN() { OUT="$("${HERE}/stop.sh" 2>&1)"; RC=$?; }
called() { grep -q "$1" "${ST}/calls"; }

echo "== a dirty clone refuses and never disables"
setup loaded active enabled ' M data-pipeline/grading/j.jsonl'
RUN
[ "$RC" -ne 0 ] && ok "non-zero exit" || fail "exited 0 on a dirty clone"
called "systemctl disable" && fail "disabled despite uncommitted verdicts" || ok "disable never called"
grep -q "git -C ${CLONE} add -A" <<<"$OUT" && ok "says how to commit" || fail "no commit hint"
grep -q "$CLONE" <<<"$OUT" && ok "names the clone from the unit environment" || fail "clone path missing"

echo "== an untracked file also counts as dirty"
setup loaded active enabled '?? data-pipeline/grading/new.jsonl'
RUN
[ "$RC" -ne 0 ] && ! called "systemctl disable" && ok "refused" || fail "untracked verdicts ignored"

echo "== a clean clone disables and verifies"
setup loaded active enabled ''
RUN
[ "$RC" -eq 0 ] && ok "exit 0" || fail "exit ${RC}: ${OUT}"
called "systemctl disable --now metaforge-grading.service" && ok "disable --now called" || fail "disable not called"
grep -q "502" <<<"$OUT" && ok "warns routes answer 502" || fail "no 502 note"
grep -q "deploy.sh" <<<"$OUT" && ok "warns deploy.sh restarts it" || fail "no deploy.sh note"

echo "== already stopped and disabled: reports and exits 0 without disable"
setup loaded inactive disabled ' M x'
RUN
[ "$RC" -eq 0 ] && ok "exit 0" || fail "exit ${RC}"
called "systemctl disable" && fail "disable called again" || ok "disable not called"
grep -qi "already" <<<"$OUT" && ok "says so" || fail "silent"

echo "== a disable that leaves the unit active fails"
setup loaded active enabled ''
touch "${ST}/disable_sticky"
RUN
[ "$RC" -ne 0 ] && ok "non-zero exit" || fail "claimed success while active"
grep -qi "still active" <<<"$OUT" && ok "says why" || fail "no reason"

echo "== a missing unit exits 0"
setup not-found inactive disabled ''
RUN
[ "$RC" -eq 0 ] && ok "exit 0" || fail "exit ${RC}"
called "systemctl disable" && fail "disable called" || ok "disable not called"
grep -qi "not installed\|not found" <<<"$OUT" && ok "says so" || fail "silent"

echo "== already stopped and masked: reports and exits 0 without disable"
setup loaded inactive masked ' M x'
RUN
[ "$RC" -eq 0 ] && ok "exit 0" || fail "exit ${RC}: ${OUT}"
called "systemctl disable" && fail "disable called on a masked unit" || ok "disable not called"
grep -qi "already" <<<"$OUT" && ok "says so" || fail "silent"

echo "== a running masked unit is stopped and counts as done"
setup loaded active masked ''
RUN
[ "$RC" -eq 0 ] && ok "exit 0" || fail "exit ${RC}: ${OUT}"
called "systemctl disable --now metaforge-grading.service" && ok "disable --now called" || fail "disable not called"

for PROP in LoadState Environment User; do
    echo "== a failing systemctl show of ${PROP} exits non-zero and says so"
    setup loaded active enabled ''
    echo "$PROP" > "${ST}/show_fail"
    RUN
    [ "$RC" -ne 0 ] && ok "non-zero exit" || fail "exit 0 when systemctl show ${PROP} failed"
    grep -q "systemctl show.*${PROP}" <<<"$OUT" && ok "names the failing call" || fail "no message naming ${PROP}: ${OUT}"
    called "systemctl disable" && fail "disabled after a failed read" || ok "disable not called"
done

echo "== a failing git status on the clone exits non-zero and says so"
setup loaded active enabled ''
touch "${ST}/git_fail"
RUN
[ "$RC" -ne 0 ] && ok "non-zero exit" || fail "exit 0 when git status failed"
grep -q "git status failed in ${CLONE}" <<<"$OUT" && ok "names the clone" || fail "no message: ${OUT}"
called "systemctl disable" && fail "disabled without checking the clone" || ok "disable not called"

echo ""
if [ "$FAILS" -eq 0 ]; then echo "All tests passed."; else echo "${FAILS} test(s) failed."; exit 1; fi
