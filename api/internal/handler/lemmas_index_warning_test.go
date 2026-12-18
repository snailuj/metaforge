package handler

import (
	"bytes"
	"database/sql"
	"log/slog"
	"path/filepath"
	"strings"
	"testing"

	_ "github.com/mattn/go-sqlite3"
)

// Rule: a handler opened over a DB with no index led by lemmas.synset_id logs
// an error naming the index; one opened over a DB that has it logs nothing
// about it. Either way the handler is returned.

// makeLemmasDB writes a DB holding every required table and the given extra
// DDL (indexes on lemmas). It returns the DB path.
func makeLemmasDB(t *testing.T, extraDDL ...string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "test.db")
	database, err := sql.Open("sqlite3", path)
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	for _, tbl := range []string{
		"synsets", "synset_properties_curated", "property_vocab_curated",
		"frequencies", "cluster_antonyms", "vocab_clusters", "lemma_embeddings",
	} {
		if _, err := database.Exec("CREATE TABLE " + tbl + " (id INTEGER)"); err != nil {
			t.Fatal(err)
		}
	}
	// Composite PK mirrors the real schema: its autoindex leads with lemma,
	// so it must not count as a synset_id index.
	if _, err := database.Exec(
		"CREATE TABLE lemmas (lemma TEXT, synset_id TEXT, PRIMARY KEY (lemma, synset_id))"); err != nil {
		t.Fatal(err)
	}
	for _, ddl := range extraDDL {
		if _, err := database.Exec(ddl); err != nil {
			t.Fatal(err)
		}
	}
	return path
}

// openCapturingLogs builds a handler and returns what it logged.
func openCapturingLogs(t *testing.T, dbPath string) string {
	t.Helper()
	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	defer slog.SetDefault(prev)

	h, err := NewHandler(dbPath)
	if err != nil {
		t.Fatalf("NewHandler must still succeed without the index: %v", err)
	}
	defer h.Close()
	return buf.String()
}

func TestNewHandler_WarnsWhenLemmasSynsetIndexMissing(t *testing.T) {
	logs := openCapturingLogs(t, makeLemmasDB(t))
	for _, want := range []string{"level=ERROR", "idx_lemmas_synset_id", "slow", "restore_db.sh"} {
		if !strings.Contains(logs, want) {
			t.Errorf("log should contain %q, got: %s", want, logs)
		}
	}
}

func TestNewHandler_WarnsWhenOnlyIndexLeadsWithAnotherColumn(t *testing.T) {
	// An index named like the fix but on the wrong column does not help.
	logs := openCapturingLogs(t, makeLemmasDB(t,
		"CREATE INDEX idx_lemmas_synset_id ON lemmas(lemma)"))
	if !strings.Contains(logs, "idx_lemmas_synset_id") {
		t.Errorf("wrong-column index should still warn, got: %q", logs)
	}
}

func TestNewHandler_QuietWhenLemmasSynsetIndexPresent(t *testing.T) {
	logs := openCapturingLogs(t, makeLemmasDB(t,
		"CREATE INDEX idx_lemmas_synset_id ON lemmas(synset_id)"))
	if strings.Contains(logs, "idx_lemmas_synset_id") {
		t.Errorf("no warning expected when the index exists, got: %s", logs)
	}
}

func TestNewHandler_QuietWhenDifferentlyNamedIndexLeadsWithSynsetID(t *testing.T) {
	logs := openCapturingLogs(t, makeLemmasDB(t,
		"CREATE INDEX lemmas_by_synset ON lemmas(synset_id, lemma)"))
	if strings.Contains(logs, "idx_lemmas_synset_id") {
		t.Errorf("any index led by synset_id satisfies the check, got: %s", logs)
	}
}
