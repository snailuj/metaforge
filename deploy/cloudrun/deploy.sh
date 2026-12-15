#!/usr/bin/env bash
# Deploys metaforge production to Cloud Run in Sydney, behind Firebase Hosting
# for the custom domain (Cloud Run domain mapping is not offered in Sydney).
#
#   deploy/cloudrun/deploy.sh --project PROJECT --data DIR [--dry-run]
#
# DIR is the folder build.sh takes: lexicon_v2.db and forest_cache.db.
# Safe to re-run: it creates the image repository only when missing, and each
# run pushes a new image and points the service at it.
#
# One-time steps it does not do: create the project and link billing, add
# Firebase to the project, connect metaforge.julianit.me in the Firebase
# console, and run budget.sh.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo_root="$(cd "$here/../.." && pwd)"
project="" data="" dry_run=0
region="australia-southeast1" registry="metaforge" service="metaforge"
build_sh="${METAFORGE_BUILD_SH:-$here/build.sh}"
firebase="${FIREBASE:-npx --yes firebase-tools@15.40.0}"

while (( $# )); do
    case "$1" in
        --project) project="$2"; shift 2 ;;
        --data) data="$2"; shift 2 ;;
        --dry-run) dry_run=1; shift ;;
        *) echo "unknown argument: $1" >&2; exit 2 ;;
    esac
done
[[ -n "$project" ]] || { echo "--project is required" >&2; exit 2; }
[[ -n "$data" ]] || { echo "--data is required" >&2; exit 2; }

run() {
    echo "+ $*"
    (( dry_run )) || "$@"
}

host="$region-docker.pkg.dev"
image="$host/$project/$registry/$service:$(git -C "$repo_root" rev-parse --short=12 HEAD)"

run gcloud services enable run.googleapis.com artifactregistry.googleapis.com \
    firebasehosting.googleapis.com --project "$project"

if (( dry_run )) || ! gcloud artifacts repositories describe "$registry" \
        --location "$region" --project "$project" >/dev/null 2>&1; then
    run gcloud artifacts repositories create "$registry" --repository-format docker \
        --location "$region" --project "$project"
fi
# The free tier stores 0.5 GiB and one image is close to that: keep two.
policy="$(mktemp)"
trap 'rm -f "$policy"' EXIT
cat >"$policy" <<'JSON'
[
  {"name": "keep-two", "action": {"type": "Keep"}, "mostRecentVersions": {"keepCount": 2}},
  {"name": "delete-rest", "action": {"type": "Delete"}, "condition": {"tagState": "any"}}
]
JSON
run gcloud artifacts repositories set-cleanup-policies "$registry" \
    --location "$region" --project "$project" --policy "$policy"

run "$build_sh" --data "$data" --tag "$image"
run gcloud auth configure-docker "$host" --quiet
run docker push "$image"

# No secrets and no Anthropic key: --clear-secrets removes any set by hand.
# One instance caps what a traffic flood can bill.
run gcloud run deploy "$service" \
    --image "$image" \
    --project "$project" \
    --region "$region" \
    --allow-unauthenticated \
    --min-instances 0 \
    --max-instances 1 \
    --concurrency 80 \
    --cpu 1 \
    --memory 1Gi \
    --port 8080 \
    --clear-secrets

# shellcheck disable=SC2086
run $firebase deploy --only hosting --project "$project" \
    --config "$here/firebase/firebase.json" --non-interactive

if (( ! dry_run )); then
    echo "Cloud Run URL: $(gcloud run services describe "$service" --region "$region" \
        --project "$project" --format 'value(status.url)')"
fi
