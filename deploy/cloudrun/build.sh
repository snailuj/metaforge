#!/usr/bin/env bash
# Builds the metaforge Cloud Run image from this checkout plus a data folder.
#
#   deploy/cloudrun/build.sh --data DIR [--tag TAG]
#
# DIR holds lexicon_v2.db and forest_cache.db. To turn the lexicon_v2.sql dump
# into the .db, run data-pipeline/scripts/restore_db.sh. Take the cache with
# `sqlite3 SRC ".backup DIR/forest_cache.db"` so a live WAL file is folded in. Neither is in git, so the copy taken off claudius is the
# input. The build fails if the lexicon is missing or the cache holds no
# forests: an image without them would answer 503 to every forest.
set -euo pipefail

repo="$(cd "$(dirname "$0")/../.." && pwd)"
data="" tag="metaforge:local"
while (( $# )); do
    case "$1" in
        --data) data="$2"; shift 2 ;;
        --tag) tag="$2"; shift 2 ;;
        *) echo "unknown argument: $1" >&2; exit 2 ;;
    esac
done
[[ -n "$data" && -d "$data" ]] || { echo "--data DIR is required and must exist" >&2; exit 2; }
data="$(cd "$data" && pwd)"
[[ -f "$data/lexicon_v2.db" ]] || { echo "$data/lexicon_v2.db is missing" >&2; exit 1; }
[[ -f "$data/forest_cache.db" ]] || { echo "$data/forest_cache.db is missing" >&2; exit 1; }

# Checksums go to the log so a deployed image can be traced to its inputs.
echo "inputs:"
(cd "$data" && sha256sum lexicon_v2.db forest_cache.db)
echo "commit: $(git -C "$repo" rev-parse HEAD)$(git -C "$repo" diff --quiet || echo ' (dirty)')"

# METAFORGE_DOCKER_BUILD_FLAGS adds flags for a host that needs them, such
# as --network host and proxy build args behind a corporate proxy.
# shellcheck disable=SC2086
DOCKER_BUILDKIT=1 docker build ${METAFORGE_DOCKER_BUILD_FLAGS:-} \
    --build-context "data=$data" \
    --build-arg "GIT_COMMIT=$(git -C "$repo" rev-parse HEAD)" \
    -f "$repo/deploy/cloudrun/Dockerfile" \
    -t "$tag" \
    "$repo"
echo "built $tag"
