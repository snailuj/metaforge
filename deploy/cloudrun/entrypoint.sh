#!/bin/sh
# Starts the API and Caddy; if either exits, the container exits so Cloud Run
# replaces the instance. The cache is copied to /tmp because SQLite in WAL mode
# needs a writable directory beside it, and the image's /app is read-only.
set -eu

cp /app/data/forest_cache.db "$METAFORGE_FOREST_CACHE"
echo "entrypoint: forest cache copied to $METAFORGE_FOREST_CACHE"

/app/metaforge \
    -port 8081 \
    -db /app/data/lexicon_v2.db \
    -strings /app/strings \
    -cors-origin "$METAFORGE_CORS_ORIGIN" &
api=$!

caddy run --config /app/Caddyfile --adapter caddyfile &
caddy=$!

trap 'kill -TERM "$api" "$caddy" 2>/dev/null' TERM INT
# POSIX sh has no wait -n: poll until one of them is gone.
while kill -0 "$api" 2>/dev/null && kill -0 "$caddy" 2>/dev/null; do
    sleep 1
done
echo "entrypoint: a process exited; stopping" >&2
kill -TERM "$api" "$caddy" 2>/dev/null || true
wait
exit 1
