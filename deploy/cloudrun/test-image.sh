#!/usr/bin/env bash
# Smoke test for the Cloud Run image. Builds it from fixture data, runs it the
# way Cloud Run does (PORT set, no secrets) and checks each route the SPA uses.
# Run from anywhere: deploy/cloudrun/test-image.sh. Needs docker and python3.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
work="$(mktemp -d)"
tag="metaforge-cloudrun-test:$$"
name="metaforge-cloudrun-test-$$"
port=18080
fails=0

cleanup() {
    docker rm -f "$name" >/dev/null 2>&1 || true
    docker rmi -f "$tag" >/dev/null 2>&1 || true
    rm -rf "$work"
}
trap cleanup EXIT

check() { # name, expected, actual
    if [[ "$2" == "$3" ]]; then echo "PASS $1"; else echo "FAIL $1: want $2, got $3"; fails=$((fails + 1)); fi
}

# A lexicon with just the tables the API checks for at start-up, and one
# lemma so the forest route's known-word gate lets "patience" through.
make_lexicon() {
    python3 -I - "$1" <<'PY'
import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.executescript("""
CREATE TABLE synsets (synset_id TEXT PRIMARY KEY, pos TEXT, definition TEXT);
CREATE TABLE lemmas (lemma TEXT, synset_id TEXT);
CREATE TABLE synset_properties_curated (synset_id TEXT);
CREATE TABLE property_vocab_curated (id INTEGER);
CREATE TABLE frequencies (lemma TEXT, zipf REAL);
CREATE TABLE cluster_antonyms (id INTEGER);
CREATE TABLE vocab_clusters (id INTEGER);
CREATE TABLE lemma_embeddings (lemma TEXT);
INSERT INTO synsets VALUES ('s1', 'n', 'calm endurance');
INSERT INTO lemmas VALUES ('patience', 's1'), ('grief', 's1');
""")
db.commit()
PY
}

# A forest cache holding one forest for "patience" at 3 hops. The schema is
# the one in api/internal/forestcache/store.go; the build re-applies it.
make_cache() {
    python3 -I - "$1" <<'PY'
import json, sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.executescript("""
CREATE TABLE forests (id INTEGER PRIMARY KEY AUTOINCREMENT, version TEXT NOT NULL,
  word TEXT NOT NULL, max_hops INTEGER NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL);
""")
body = json.dumps({"source": "patience", "max_hops": 3, "model": "fixture"})
db.execute("INSERT INTO forests (version, word, max_hops, body, created_at) VALUES (?,?,?,?,?)",
           ("fixture", "patience", 3, body, "2026-12-01T00:00:00Z"))
db.commit()
PY
}

status() { curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port$1"; }

echo "== an empty cache must fail the build"
mkdir -p "$work/empty"
make_lexicon "$work/empty/lexicon_v2.db"
python3 -I -c "import sqlite3,sys; sqlite3.connect(sys.argv[1]).execute('CREATE TABLE forests (id INTEGER PRIMARY KEY AUTOINCREMENT, version TEXT NOT NULL, word TEXT NOT NULL, max_hops INTEGER NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL)')" "$work/empty/forest_cache.db"
# Check the reason too, so a build broken for another cause cannot pass this.
if "$here/build.sh" --data "$work/empty" --tag "$tag" >"$work/empty.log" 2>&1; then
    check "empty cache refused" "build failed" "build succeeded"
elif grep -q 'forest cache is empty' "$work/empty.log"; then
    check "empty cache refused" "refused as empty" "refused as empty"
else
    check "empty cache refused" "refused as empty" "failed for another reason"
    tail -20 "$work/empty.log"
fi

echo "== build from a lexicon and a filled cache"
mkdir -p "$work/data"
make_lexicon "$work/data/lexicon_v2.db"
make_cache "$work/data/forest_cache.db"
"$here/build.sh" --data "$work/data" --tag "$tag"

echo "== run as Cloud Run does: PORT set, read-only root, no secrets"
docker run -d --name "$name" --read-only --tmpfs /tmp -e PORT=8080 -p "$port:8080" "$tag" >/dev/null
for _ in $(seq 1 30); do [[ "$(status /health)" == 200 ]] && break; sleep 1; done

check "health" 200 "$(status /health)"
check "SPA root" 200 "$(status /)"
check "SPA deep link falls back to index" 200 "$(status /some/client/route)"
check "strings" 200 "$(status /strings/v1/ui.ftl)"
check "cached forest" 200 "$(status '/forge/forest?word=patience&max_hops=3')"
check "uncached hop count" 503 "$(status '/forge/forest?word=patience&max_hops=2')"
check "uncached word" 503 "$(status '/forge/forest?word=grief&max_hops=3')"
check "fresh forest refused" 503 "$(status '/forge/forest?word=patience&max_hops=3&fresh=1')"
check "runs as non-root" 1 "$(docker exec "$name" sh -c '[ "$(id -u)" != 0 ] && echo 1 || echo 0')"
check "no Anthropic key in env" 0 "$(docker exec "$name" sh -c 'env | grep -c ANTHROPIC || true')"

if (( fails )); then
    echo "--- container log"; docker logs "$name" 2>&1 | tail -40
    echo "$fails check(s) failed"; exit 1
fi
echo "all checks passed"
