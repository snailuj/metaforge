#!/usr/bin/env bash
# Metaforge production deploy
# Idempotent: pull -> check Rust -> restore DB -> build frontend -> build Go -> drop Caddy snippet -> reload
#
# Drops a single-site Caddy snippet into /etc/caddy/conf.d/.
# Does NOT own or restart the Caddy service -- julianit-caddy.service
# imports all snippets via: import /etc/caddy/conf.d/*.caddy
#
# Usage: ./deploy.sh
#
# The graph's physics engine is built from source here, with the Rust toolchain pinned in
# web/physics-wasm/rust-toolchain.toml, and the graph does not run without it. The script
# installs nothing; if the toolchain is missing it stops before changing anything but the
# checkout, and prints these steps. One-time setup, as the user running this (also in
# deploy/staging/README.md):
#   curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain none
#   . "$HOME/.cargo/env"
#   cd web/physics-wasm && rustup show     # installs the pinned toolchain and wasm target
#   rustup target list --installed         # check: lists wasm32-unknown-unknown
#
# Rollback to the last unit that ran as agent (65138329), run from the worktree root.
# This deploy hands /var/lib/metaforge to metaforge, and the agent unit cannot open
# the ledger there until it is given back, so ownership is restored first:
#   sudo systemctl stop metaforge-api
#   sudo chown -R agent:agent /var/lib/metaforge
#   git show 65138329:deploy/production/metaforge-api.service \
#     | sed "s|__WORKTREE__|$PWD|g" | sudo tee /etc/systemd/system/metaforge-api.service >/dev/null
#   sudo systemctl daemon-reload && sudo systemctl start metaforge-api

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=../lib/api-host.sh
. "${SCRIPT_DIR}/../lib/api-host.sh"
# shellcheck source=../lib/wasm-host.sh
. "${SCRIPT_DIR}/../lib/wasm-host.sh"
WORKTREE="$(cd "${SCRIPT_DIR}/../.." && pwd)"
CADDY_SNIPPETS="/etc/caddy/conf.d"
DOMAIN="metaforge.julianit.me"
API_PORT=8080
SERVICE_NAME="metaforge-api"

echo "=== Metaforge Production Deploy ==="
echo "Worktree: ${WORKTREE}"
echo "Domain:   ${DOMAIN}"
echo ""

# 1. Pull latest
echo "--- git pull --ff-only ---"
cd "${WORKTREE}"
git pull --ff-only
echo ""

# 1b. Fail before any work if the Rust toolchain is missing; the pin may have just changed.
echo "--- Check Rust toolchain ---"
check_wasm_toolchain "${WORKTREE}/web/physics-wasm" || exit 1
echo ""

# 2. Restore DB from SQL dump
echo "--- Restore database ---"
"${WORKTREE}/data-pipeline/scripts/restore_db.sh"
echo ""

# 3. Build frontend. npm install scripts run as agent, so this comes BEFORE the Go
# build and the build refuses source they changed (see build_go_checked for what that
# does not cover).
echo "--- Build frontend ---"
cd "${WORKTREE}/web"
npm ci --prefer-offline
npm run build:wasm
npm run build
echo ""

# 4. Build Go API
echo "--- Build Go API ---"
export PATH="/usr/local/go/bin:${PATH}"
build_go_checked "${WORKTREE}" metaforge ./cmd/metaforge
echo "Built: ${WORKTREE}/api/metaforge"
# Root-owned copy for the unit to run; see the unit.
install_root_binary "${WORKTREE}/api/metaforge" "/usr/local/lib/metaforge/production/metaforge"
echo ""

# 5. Service user, state, key files, then the API systemd service. The unit runs
# as ${MF_USER} (see the unit), so these come first.
echo "--- Prepare service user and state ---"
ensure_service_user
ensure_state_dir production
secure_key_files forest.env
migrate_forest_cache production "${SERVICE_NAME}" "${WORKTREE}"
echo ""

echo "--- Install API service ---"
sed "s|__WORKTREE__|${WORKTREE}|g" "${SCRIPT_DIR}/metaforge-api.service" \
    | sudo tee /etc/systemd/system/${SERVICE_NAME}.service > /dev/null
mark_unit_installed
echo "Installed: ${SERVICE_NAME}.service"

# 6. Drop Caddy snippet
echo "--- Drop Caddy snippet ---"
sed "s|__WORKTREE__|${WORKTREE}|g" "${SCRIPT_DIR}/metaforge-prod.caddy" \
    | sudo tee "${CADDY_SNIPPETS}/metaforge.caddy" > /dev/null
echo "Installed: ${CADDY_SNIPPETS}/metaforge.caddy"
echo ""

# 7. Reload services
echo "--- Reload services ---"
sudo systemctl daemon-reload
sudo systemctl enable "${SERVICE_NAME}"
sudo systemctl restart "${SERVICE_NAME}"
mark_service_restarted
sleep 2
# Via the unit so the adapt sees its EnvironmentFile: other snippets (staging's
# grading auth) reference {$VAR} secrets that a bare `caddy reload` lacks.
sudo systemctl reload julianit-caddy
echo ""

# 8. Health checks
echo "--- Health checks ---"
PASS=0
FAIL=0

check() {
    local label="$1"
    local url="$2"
    local expect="$3"
    if curl -sf --max-time 5 "$url" | grep -q "$expect"; then
        echo "  PASS: ${label}"
        PASS=$((PASS + 1))
    else
        echo "  FAIL: ${label}"
        FAIL=$((FAIL + 1))
    fi
}

check "API direct"    "http://127.0.0.1:${API_PORT}/health" '"status"'
check "API via Caddy" "https://${DOMAIN}/health"             '"status"'
check "Frontend"      "https://${DOMAIN}/"                   '<!doctype html>'
check "Thesaurus"     "https://${DOMAIN}/thesaurus/lookup?word=happy" '"senses"'

echo ""
echo "=== Results: ${PASS} passed, ${FAIL} failed ==="

if [ "$FAIL" -gt 0 ]; then
    echo ""
    echo "Service status:"
    sudo systemctl status "${SERVICE_NAME}" --no-pager -l || true
    exit 1
fi

echo ""
echo "Production is live at https://${DOMAIN}/"
