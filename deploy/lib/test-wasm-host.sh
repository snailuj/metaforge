#!/usr/bin/env bash
# Tests for deploy/lib/wasm-host.sh with fake rustup and cargo on a scratch PATH and HOME,
# so nothing is installed and the real toolchain is never touched:
#   deploy/lib/test-wasm-host.sh
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
# shellcheck source=wasm-host.sh
. "${HERE}/wasm-host.sh"

FAILS=0
ok()   { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; FAILS=$((FAILS + 1)); }

# A physics-wasm dir with a pinned toolchain file.
DIR="${T}/physics-wasm"; mkdir -p "$DIR"
printf '[toolchain]\nchannel = "1.97.0"\ntargets = ["wasm32-unknown-unknown"]\n' > "${DIR}/rust-toolchain.toml"

# New scratch home with a fake rustup. TOOLCHAINS and TARGETS say what it reports.
fake_home() { # <toolchains> <targets> [no-cargo] [no-rustup]
    local h; h="$(mktemp -d -p "$T")"; mkdir -p "${h}/.cargo/bin"
    if [ -z "${4:-}" ]; then
        cat > "${h}/.cargo/bin/rustup" <<SH
#!/bin/sh
case "\$1" in
  toolchain) printf '%s\n' $1 ;;
  target)    printf '%s\n' $2 ;;
esac
echo "\$*" >> "${h}/rustup.calls"
SH
        chmod +x "${h}/.cargo/bin/rustup"
    fi
    [ -n "${3:-}" ] || { printf '#!/bin/sh\nexit 0\n' > "${h}/.cargo/bin/cargo"; chmod +x "${h}/.cargo/bin/cargo"; }
    echo "$h"
}
# Runs the check in a subshell with only the fake home's bin dir and the system tools on PATH.
run_check() { # <home> -> sets OUT and RC
    OUT="$(HOME="$1" PATH="/usr/bin:/bin" bash -c ". '${HERE}/wasm-host.sh'; check_wasm_toolchain '${DIR}'; rc=\$?; echo \"cargo=\$(command -v cargo)\"; exit \$rc" 2>&1)"
    RC=$?
}

echo "== check_wasm_toolchain"
H="$(fake_home "1.97.0-x86_64-unknown-linux-gnu" "wasm32-unknown-unknown x86_64-unknown-linux-gnu")"
run_check "$H"
[ "$RC" = 0 ] && ok "passes when the pinned toolchain and target are installed" || fail "rc=$RC: $OUT"
case "$OUT" in *"cargo=${H}/.cargo/bin/cargo"*) ok "puts \$HOME/.cargo/bin on PATH for the build";; *) fail "cargo not on PATH: $OUT";; esac

H="$(fake_home "1.97.0-x86_64-unknown-linux-gnu" "wasm32-unknown-unknown" no-cargo)"
run_check "$H"
[ "$RC" != 0 ] && ok "fails without cargo" || fail "passed without cargo"
case "$OUT" in *"cargo is not on PATH"*"sh.rustup.rs"*"rustup show"*) ok "names cargo and prints the install commands";; *) fail "message: $OUT";; esac

H="$(fake_home "" "" "" no-rustup)"
run_check "$H"
[ "$RC" != 0 ] && ok "fails without rustup" || fail "passed without rustup"
case "$OUT" in *"rustup is not on PATH"*"--default-toolchain none"*) ok "names rustup and prints the install commands";; *) fail "message: $OUT";; esac

H="$(fake_home "stable-x86_64-unknown-linux-gnu" "wasm32-unknown-unknown")"
run_check "$H"
[ "$RC" != 0 ] && ok "fails when the pinned toolchain is not installed" || fail "passed with the wrong toolchain"
case "$OUT" in *"toolchain 1.97.0 is not installed"*"rustup show"*) ok "names the pinned toolchain";; *) fail "message: $OUT";; esac

H="$(fake_home "1.97.0-x86_64-unknown-linux-gnu" "x86_64-unknown-linux-gnu")"
run_check "$H"
[ "$RC" != 0 ] && ok "fails when the wasm target is not installed" || fail "passed without the target"
case "$OUT" in *"wasm32-unknown-unknown is not installed for 1.97.0"*"rustup show"*) ok "names the target";; *) fail "message: $OUT";; esac

echo "== idempotent"
H="$(fake_home "1.97.0-x86_64-unknown-linux-gnu" "wasm32-unknown-unknown")"
run_check "$H"; first="$RC"; run_check "$H"
[ "$first" = 0 ] && [ "$RC" = 0 ] && ok "a second run changes nothing and passes again" || fail "second run rc=$RC"
[ -s "${H}/rustup.calls" ] || fail "the check never asked rustup anything"
grep -qE "^(toolchain install|target add|component add|update|default|self)" "${H}/rustup.calls" && fail "the check installed something" || ok "never calls an installing rustup subcommand"

echo "== build_wasm_or_warn (production, while the canvas renderer is behind its switch)"
# The web dir holds physics-wasm; a fake npm records each call and where it ran.
WEB="$T"
fake_npm() { # <home> <exit code>
    cat > "${1}/.cargo/bin/npm" <<SH
#!/bin/sh
echo "\$(pwd) \$*" >> "${1}/npm.calls"
exit $2
SH
    chmod +x "${1}/.cargo/bin/npm"
}
run_build() { # <home> -> sets OUT and RC
    OUT="$(HOME="$1" PATH="${1}/.cargo/bin:/usr/bin:/bin" bash -c ". '${HERE}/wasm-host.sh'; build_wasm_or_warn '${WEB}'" 2>&1)"
    RC=$?
}

H="$(fake_home "1.97.0-x86_64-unknown-linux-gnu" "wasm32-unknown-unknown")"; fake_npm "$H" 0
run_build "$H"
[ "$RC" = 0 ] && ok "passes when the toolchain is there and the build works" || fail "rc=$RC: $OUT"
grep -qx "${WEB} run build:wasm" "${H}/npm.calls" 2>/dev/null && ok "builds the physics engine from the web dir" || fail "npm calls: $(cat "${H}/npm.calls" 2>/dev/null)"

H="$(fake_home "" "" "" no-rustup)"; fake_npm "$H" 0
run_build "$H"
[ "$RC" = 0 ] && ok "carries on without Rust" || fail "failed without Rust: rc=$RC"
case "$OUT" in *"WARNING"*"canvas renderer will not load"*) ok "warns that the canvas renderer will not load";; *) fail "message: $OUT";; esac
[ -e "${H}/npm.calls" ] && fail "ran npm without a toolchain" || ok "builds nothing without a toolchain"

H="$(fake_home "1.97.0-x86_64-unknown-linux-gnu" "wasm32-unknown-unknown")"; fake_npm "$H" 1
run_build "$H"
[ "$RC" != 0 ] && ok "fails when the toolchain is there but the build fails" || fail "a failed build passed"

echo "== production deploy"
PROD="${HERE}/../production/deploy.sh"
wasm_line="$(grep -n 'build_wasm_or_warn ' "$PROD" | head -n1 | cut -d: -f1)"
build_line="$(grep -n '^npm run build$' "$PROD" | head -n1 | cut -d: -f1)"
[ -n "$wasm_line" ] && [ -n "$build_line" ] && [ "$wasm_line" -lt "$build_line" ] \
    && ok "builds the physics engine, or warns, before the frontend build" \
    || fail "build_wasm_or_warn line '${wasm_line}', npm run build line '${build_line}'"
grep -q 'wasm-host.sh' "$PROD" && ok "sources the wasm toolchain check" || fail "does not source wasm-host.sh"

echo ""
[ "$FAILS" = 0 ] && echo "All passed" || { echo "${FAILS} failed"; exit 1; }
