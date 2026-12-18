#!/usr/bin/env bash
# Tests deploy.sh and budget.sh against stub gcloud, docker and firebase
# commands that record their arguments. Nothing reaches Google.
# Run: deploy/cloudrun/test-deploy.sh
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
fails=0

check() { # name, command that must succeed
    if eval "$2"; then echo "PASS $1"; else echo "FAIL $1"; fails=$((fails + 1)); fi
}

# Each stub appends one line per call to $CALLS. STUB_MISSING lists resources
# whose describe/list call should report "not found".
mkdir -p "$work/bin"
for cmd in gcloud docker firebase; do
    cat >"$work/bin/$cmd" <<STUB
#!/usr/bin/env bash
echo "$cmd \$*" >>"\$CALLS"
case "\$*" in
    *"artifacts repositories describe"*) [[ "\${STUB_MISSING:-}" == *repo* ]] && exit 1 ;;
    *"billing budgets list"*) [[ "\${STUB_MISSING:-}" == *budget* ]] || echo "budgets/123" ;;
    *"run services describe"*) echo "https://metaforge-abc-ts.a.run.app" ;;
esac
exit 0
STUB
    chmod +x "$work/bin/$cmd"
done
# build.sh is replaced too: its own test is test-image.sh.
cat >"$work/build.sh" <<'STUB'
#!/usr/bin/env bash
echo "build $*" >>"$CALLS"
STUB
chmod +x "$work/build.sh"

run() { # calls-file, script, args...
    local calls="$1"; shift
    : >"$calls"
    PATH="$work/bin:$PATH" CALLS="$calls" METAFORGE_BUILD_SH="$work/build.sh" FIREBASE=firebase "$@"
}

echo "== first deploy: repository missing"
c="$work/first"
STUB_MISSING=repo run "$c" "$here/deploy.sh" --project mf-test --data "$work" >/dev/null
deploy_line="$(grep 'gcloud run deploy' "$c" || true)"
check "repository created when missing" "grep -q 'artifacts repositories create metaforge' '$c'"
check "cleanup policy keeps image storage small" "grep -q 'set-cleanup-policies' '$c'"
check "image built from the data folder" "grep -q 'build --data $work --tag australia-southeast1-docker.pkg.dev/mf-test/metaforge/metaforge:' '$c'"
check "image pushed" "grep -q 'docker push australia-southeast1-docker.pkg.dev/mf-test/metaforge/metaforge:' '$c'"
check "region is Sydney" "[[ '$deploy_line' == *'--region australia-southeast1'* ]]"
check "scales to zero" "[[ '$deploy_line' == *'--min-instances 0'* ]]"
check "at most one instance" "[[ '$deploy_line' == *'--max-instances 1'* ]]"
check "public" "[[ '$deploy_line' == *'--allow-unauthenticated'* ]]"
check "secrets cleared" "[[ '$deploy_line' == *'--clear-secrets'* ]]"
check "no Anthropic setting anywhere" "! grep -qi anthropic '$c'"
check "Firebase Hosting deployed after Cloud Run" \
    "[[ \$(grep -n 'gcloud run deploy' '$c' | cut -d: -f1) -lt \$(grep -n 'firebase deploy --only hosting' '$c' | cut -d: -f1) ]]"

echo "== second deploy: repository exists"
c="$work/second"
run "$c" "$here/deploy.sh" --project mf-test --data "$work" >/dev/null
check "existing repository not recreated" "! grep -q 'artifacts repositories create' '$c'"

echo "== dry run"
c="$work/dry"
out="$(run "$c" "$here/deploy.sh" --project mf-test --data "$work" --dry-run)"
check "dry run calls nothing" "[[ ! -s '$c' ]]"
check "dry run prints the deploy" "[[ '$out' == *'gcloud run deploy metaforge'* ]]"

echo "== missing arguments"
check "project required" "! run '$work/x' '$here/deploy.sh' --data '$work' 2>/dev/null"
check "data required" "! run '$work/x' '$here/deploy.sh' --project mf-test 2>/dev/null"

echo "== budget"
c="$work/budget-new"
STUB_MISSING=budget run "$c" "$here/budget.sh" --billing-account 0000-1111 --project mf-test >/dev/null
check "budget created when missing" "grep -q 'billing budgets create' '$c'"
check "budget is NZD 5 on the project" "grep -q -- '--budget-amount=5NZD' '$c' && grep -q -- '--filter-projects=projects/mf-test' '$c'"
c="$work/budget-old"
run "$c" "$here/budget.sh" --billing-account 0000-1111 --project mf-test >/dev/null
check "existing budget not duplicated" "! grep -q 'billing budgets create' '$c'"

if (( fails )); then echo "$fails check(s) failed"; exit 1; fi
echo "all checks passed"
