#!/usr/bin/env bash
# Restore lexicon_v2.db from the SQL text dump.
# Idempotent: always creates a fresh database from the dump.
#
# Usage: ./restore_db.sh [sql_file] [db_file]
#   Defaults:
#     sql_file = data-pipeline/output/lexicon_v2.sql
#     db_file  = data-pipeline/output/lexicon_v2.db

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

SQL_FILE="${1:-$PROJECT_ROOT/data-pipeline/output/lexicon_v2.sql}"
DB_FILE="${2:-$PROJECT_ROOT/data-pipeline/output/lexicon_v2.db}"

if [ ! -f "$SQL_FILE" ]; then
  echo "Error: SQL dump not found: $SQL_FILE" >&2
  exit 1
fi

echo "Restoring database from: $SQL_FILE"
echo "                     to: $DB_FILE"

# Remove existing db to ensure clean restore
rm -f "$DB_FILE"

sqlite3 "$DB_FILE" < "$SQL_FILE"

# Dumps predating the index omit it, and every /thesaurus/lookup joins lemmas
# on synset_id (1.4 s per lookup without it, ~50 ms with). IF NOT EXISTS keeps
# this a no-op for dumps that already carry it.
sqlite3 "$DB_FILE" "CREATE INDEX IF NOT EXISTS idx_lemmas_synset_id ON lemmas(synset_id);"
echo "Ensured index idx_lemmas_synset_id on lemmas(synset_id)."

# /thesaurus/lookups filters relations by source_synset IN (...) AND
# relation_type IN (...). With only the single-column indexes the planner picks
# idx_relations_type and scans every relation of those types (906 ms for 68
# words; 129 ms with this index and ANALYZE).
sqlite3 "$DB_FILE" "CREATE INDEX IF NOT EXISTS idx_relations_source_type ON relations(source_synset, relation_type);"
echo "Ensured index idx_relations_source_type on relations(source_synset, relation_type)."

# A restored db has no sqlite_stat1, so the planner cannot tell the indexes apart.
sqlite3 "$DB_FILE" "ANALYZE;"
echo "Ran ANALYZE."

echo "Done. Restored $(sqlite3 "$DB_FILE" "SELECT count(*) FROM sqlite_master WHERE type='table';") tables."
