package forestcache

import (
	"context"
	"database/sql"
	"fmt"
	"math/rand/v2"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/snailuj/metaforge/internal/forest"
)

func sampleForest(line string) forest.Forest {
	return forest.Forest{
		Source: "patience", MaxHops: 3, Model: "claude-haiku-5-5",
		Nodes: []forest.Node{
			{ID: "patience", Word: "patience", Role: forest.RoleSource},
			{ID: "seed vault", Word: "seed vault", Role: forest.RoleEndpoint},
		},
		Edges: []forest.Edge{{Source: "patience", Target: "seed vault", Grounds: []string{"keeps"}}},
		Endpoints: []forest.Endpoint{{
			ID: "seed vault", Path: []string{"patience", "seed vault"}, Grounds: []string{"keeps"},
			Line: line, Score: 7, Reason: "cold",
		}},
		Stats: forest.Stats{Generated: 3, Kept: 1, Rejected: forest.Rejected{LowScore: 2}},
	}
}

func openTest(t *testing.T, path, version string, poolSize int) *Store {
	t.Helper()
	s, err := Open(path, version, poolSize)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s
}

func rows(t *testing.T, s *Store, where string, args ...any) int {
	t.Helper()
	var n int
	if err := s.db.QueryRow("SELECT COUNT(*) FROM forests WHERE "+where, args...).Scan(&n); err != nil {
		t.Fatalf("count: %v", err)
	}
	return n
}

func TestRandomOnEmptyPoolMisses(t *testing.T) {
	s := openTest(t, filepath.Join(t.TempDir(), "c.db"), "v1", 4)
	_, ok, err := s.Random(context.Background(), "patience", 3)
	if err != nil || ok {
		t.Errorf("ok=%v err=%v, want a clean miss", ok, err)
	}
}

func TestAddThenRandomRoundTrips(t *testing.T) {
	s := openTest(t, filepath.Join(t.TempDir(), "c.db"), "v1", 4)
	want := sampleForest("Patience is a seed vault.")
	id, err := s.Add(context.Background(), "patience", 3, want)
	if err != nil {
		t.Fatalf("Add: %v", err)
	}
	want.ID = id
	got, ok, err := s.Random(context.Background(), "patience", 3)
	if err != nil || !ok || !reflect.DeepEqual(got, want) {
		t.Errorf("Random = %+v ok=%v err=%v, want %+v", got, ok, err, want)
	}
}

// Rule: a pool is (word, max_hops); the version a forest was written under
// never decides whether it is served.
func TestPoolsAreIsolatedByWordAndHopsNotVersion(t *testing.T) {
	path := filepath.Join(t.TempDir(), "c.db")
	s := openTest(t, path, "v1", 4)
	ctx := context.Background()
	if _, err := s.Add(ctx, "patience", 3, sampleForest("L")); err != nil {
		t.Fatalf("Add: %v", err)
	}
	for _, miss := range []struct {
		word string
		hops int
	}{{"grief", 3}, {"patience", 2}} {
		if _, ok, _ := s.Random(ctx, miss.word, miss.hops); ok {
			t.Errorf("%s/%d hit another pool", miss.word, miss.hops)
		}
	}
	other := openTest(t, path, "v2", 4)
	if _, ok, err := other.Random(ctx, "patience", 3); !ok || err != nil {
		t.Errorf("Random ok=%v err=%v, want the v1 forest served to v2", ok, err)
	}
	if got, err := other.List(ctx, "patience", 3); err != nil || len(got) != 1 {
		t.Errorf("List = %d forests, err %v; want the v1 forest", len(got), err)
	}
	if full, err := other.Full(ctx, "patience", 3); err != nil || full {
		t.Errorf("Full = %v, %v; want a pool of 1 of 4 not full", full, err)
	}
}

// addLines adds one patience forest per line, oldest first.
func addLines(t *testing.T, s *Store, lines ...string) {
	t.Helper()
	for _, line := range lines {
		if _, err := s.Add(context.Background(), "patience", 3, sampleForest(line)); err != nil {
			t.Fatalf("Add %s: %v", line, err)
		}
	}
}

// randomLines draws n patience forests at random and returns their lines.
func randomLines(t *testing.T, s *Store, n int) map[string]bool {
	t.Helper()
	seen := map[string]bool{}
	for range n {
		f, ok, err := s.Random(context.Background(), "patience", 3)
		if err != nil || !ok {
			t.Fatalf("Random ok=%v err=%v", ok, err)
		}
		seen[f.Endpoints[0].Line] = true
	}
	return seen
}

// listedLines returns the lines of the saved patience forests, newest first.
func listedLines(t *testing.T, s *Store) []string {
	t.Helper()
	listed, err := s.List(context.Background(), "patience", 3)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	var lines []string
	for _, f := range listed {
		lines = append(lines, f.Endpoints[0].Line)
	}
	return lines
}

// Property: a retired forest never comes back at random, in the saved list or
// in the pool count, however many forests were added after it.
func TestRetiredForestsNeverReturnAtRandomOrInTheList(t *testing.T) {
	s := openTest(t, filepath.Join(t.TempDir(), "c.db"), "v1", 3)
	addLines(t, s, "L0", "L1", "L2", "L3", "L4")
	if n := rows(t, s, "word = ? AND retired = 0", "patience"); n != 3 {
		t.Fatalf("%d live forests, want a pool of 3", n)
	}
	if n := rows(t, s, "word = ? AND retired = 1", "patience"); n != 2 {
		t.Fatalf("%d retired forests, want the 2 oldest set aside, not deleted", n)
	}
	if seen := randomLines(t, s, 60); seen["L0"] || seen["L1"] || len(seen) != 3 {
		t.Errorf("Random served %v, want only and all of L2 L3 L4", seen)
	}
	if lines := listedLines(t, s); !reflect.DeepEqual(lines, []string{"L4", "L3", "L2"}) {
		t.Errorf("List = %v; want L4 L3 L2", lines)
	}
	if full, err := s.Full(context.Background(), "patience", 3); err != nil || !full {
		t.Errorf("Full = %v, %v; want a pool of 3 live forests full", full, err)
	}
}

// Property: a forest retired from the middle of the pool is skipped by the
// saved list and by Random, rather than its slot being filled or served.
func TestAHandRetiredForestIsSkippedByListAndRandom(t *testing.T) {
	s := openTest(t, filepath.Join(t.TempDir(), "c.db"), "v1", 3)
	addLines(t, s, "L0", "L1", "L2", "L3", "L4")
	if _, err := s.db.Exec(`UPDATE forests SET retired = 1 WHERE body LIKE '%"line":"L3"%'`); err != nil {
		t.Fatal(err)
	}
	if lines := listedLines(t, s); !reflect.DeepEqual(lines, []string{"L4", "L2"}) {
		t.Errorf("List = %v; want L4 L2 with L3 retired", lines)
	}
	if seen := randomLines(t, s, 60); seen["L3"] {
		t.Errorf("Random served %v, including L3 retired by hand", seen)
	}
}

// Property: the pool size bounds the live pool across versions, so adding
// under a new version retires the oldest row even when an old version wrote it.
func TestAddRetiresOldestAcrossVersions(t *testing.T) {
	path := filepath.Join(t.TempDir(), "c.db")
	ctx := context.Background()
	old := openTest(t, path, "v1", 2)
	if _, err := old.Add(ctx, "patience", 3, sampleForest("old")); err != nil {
		t.Fatalf("Add: %v", err)
	}
	cur := openTest(t, path, "v2", 2)
	for _, line := range []string{"new1", "new2"} {
		if _, err := cur.Add(ctx, "patience", 3, sampleForest(line)); err != nil {
			t.Fatalf("Add: %v", err)
		}
	}
	if n := rows(t, cur, "version = ? AND retired = 0", "v1"); n != 0 {
		t.Errorf("%d live v1 rows, want the oldest retired", n)
	}
	if n := rows(t, cur, "version = ? AND retired = 0", "v2"); n != 2 {
		t.Errorf("%d live v2 rows, want a pool of 2", n)
	}
}

// Property: a pool of one word and hop count never retires another's forests.
func TestRetiringOnePoolLeavesOthersLive(t *testing.T) {
	ctx := context.Background()
	s := openTest(t, filepath.Join(t.TempDir(), "c.db"), "v1", 1)
	for _, add := range []struct {
		word string
		hops int
	}{{"patience", 3}, {"patience", 2}, {"time", 3}, {"patience", 3}} {
		if _, err := s.Add(ctx, add.word, add.hops, sampleForest("L")); err != nil {
			t.Fatal(err)
		}
	}
	if n := rows(t, s, "retired = 1"); n != 1 {
		t.Errorf("%d retired rows, want only the first patience/3", n)
	}
}

// Property: a forest a link names stays reachable by its id for as long as its
// row exists, whether it is live or retired, and it carries that id.
func TestByIDReturnsLiveAndRetiredForestsUntilTheRowIsCleared(t *testing.T) {
	ctx := context.Background()
	s := openTest(t, filepath.Join(t.TempDir(), "c.db"), "v1", 1)
	first, err := s.Add(ctx, "patience", 3, sampleForest("first"))
	if err != nil {
		t.Fatal(err)
	}
	second, err := s.Add(ctx, "patience", 3, sampleForest("second"))
	if err != nil {
		t.Fatal(err)
	}
	if n := rows(t, s, "id = ? AND retired = 1", first); n != 1 {
		t.Fatalf("first forest is not retired; the case does not reach the retired state")
	}
	for id, line := range map[int64]string{first: "first", second: "second"} {
		f, ok, err := s.ByID(ctx, id)
		if err != nil || !ok || f.ID != id || f.Endpoints[0].Line != line {
			t.Errorf("ByID(%d) = %+v ok=%v err=%v; want %q under its id", id, f, ok, err, line)
		}
	}
	if _, ok, err := s.ByID(ctx, second+100); err != nil || ok {
		t.Errorf("ByID of a missing id: ok=%v err=%v, want a clean miss", ok, err)
	}
	if n, err := s.Clear(ctx, ClearFilter{All: true}); err != nil || n != 2 {
		t.Fatalf("Clear = %d, %v; want both rows, retired included", n, err)
	}
	if _, ok, _ := s.ByID(ctx, first); ok {
		t.Error("ByID found a cleared forest")
	}
}

// Property: a database written before the retired column existed opens
// cleanly, keeps every row live under its old id, and opens again unchanged.
func TestOpenMigratesAnOldDatabaseWithoutRetiredColumn(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	old, err := sql.Open("sqlite3", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := old.Exec(`CREATE TABLE forests (
		id INTEGER PRIMARY KEY AUTOINCREMENT, version TEXT NOT NULL, word TEXT NOT NULL,
		max_hops INTEGER NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL);
		INSERT INTO forests (id, version, word, max_hops, body, created_at)
		VALUES (41, 'v0', 'patience', 3, '{"source":"patience","endpoints":[{"id":"x","line":"legacy"}]}', '2026-10-01T00:00:00Z')`); err != nil {
		t.Fatal(err)
	}
	old.Close()

	for pass := range 2 {
		s := openTest(t, path, "v1", 4)
		if n := rows(t, s, "retired = 0"); n != pass+1 {
			t.Fatalf("pass %d: %d live rows, want %d (the old row and any added since)", pass, n, pass+1)
		}
		f, ok, err := s.ByID(context.Background(), 41)
		if err != nil || !ok || f.ID != 41 || f.Endpoints[0].Line != "legacy" {
			t.Fatalf("pass %d: ByID(41) = %+v ok=%v err=%v; want the old row", pass, f, ok, err)
		}
		if n := rows(t, s, "id = 41 AND retired = 0"); n != 1 {
			t.Fatalf("pass %d: the old row is not live", pass)
		}
		next, err := s.Add(context.Background(), "patience", 3, sampleForest("new"))
		if err != nil || next <= 41 {
			t.Fatalf("pass %d: Add = %d, %v; want an id above 41", pass, next, err)
		}
	}
}

// Rule: every row records the version it was written under.
// Property: a process that checks for the retired column, then finds another
// process added it first, still opens the cache rather than running without one.
func TestAddingTheRetiredColumnAgainSucceeds(t *testing.T) {
	s := openTest(t, filepath.Join(t.TempDir(), "raced.db"), "v1", 4)
	if n := rows(t, s, "retired = 0"); n != 0 {
		t.Fatalf("%d rows; want a fresh file that already has the column", n)
	}
	if err := alterRetired(s.db); err != nil {
		t.Fatalf("alterRetired on a file that has the column = %v; want nil", err)
	}
	if _, err := s.Add(context.Background(), "patience", 3, sampleForest("after")); err != nil {
		t.Fatalf("Add after the repeated migration: %v", err)
	}
}

func TestAddRecordsTheStoreVersion(t *testing.T) {
	s := openTest(t, filepath.Join(t.TempDir(), "c.db"), "v7", 2)
	if _, err := s.Add(context.Background(), "patience", 3, sampleForest("L")); err != nil {
		t.Fatalf("Add: %v", err)
	}
	if n := rows(t, s, "version = ?", "v7"); n != 1 {
		t.Errorf("%d rows under v7, want 1", n)
	}
}

// Rule: a store opened without a version is for reading and admin only.
func TestAddWithoutVersionIsRefused(t *testing.T) {
	s := openTest(t, filepath.Join(t.TempDir(), "c.db"), "", 2)
	if _, err := s.Add(context.Background(), "patience", 3, sampleForest("L")); err == nil {
		t.Error("Add succeeded on a store with no version")
	}
	if n := rows(t, s, "1 = 1"); n != 0 {
		t.Errorf("%d rows written, want none", n)
	}
}

func TestForestsSurviveReopen(t *testing.T) {
	path := filepath.Join(t.TempDir(), "c.db")
	s, err := Open(path, "v1", 4)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if _, err := s.Add(context.Background(), "patience", 3, sampleForest("L")); err != nil {
		t.Fatalf("Add: %v", err)
	}
	if err := s.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	again := openTest(t, path, "v1", 4)
	if _, ok, err := again.Random(context.Background(), "patience", 3); !ok || err != nil {
		t.Errorf("ok=%v err=%v after reopen, want a hit", ok, err)
	}
}

// Rule: concurrent requests may add to one pool at once.
func TestConcurrentAdds(t *testing.T) {
	s := openTest(t, filepath.Join(t.TempDir(), "c.db"), "v1", 4)
	var wg sync.WaitGroup
	errs := make(chan error, 12)
	for i := range 12 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := s.Add(context.Background(), "patience", 3, sampleForest(fmt.Sprint(i)))
			errs <- err
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatalf("Add: %v", err)
		}
	}
	if n := rows(t, s, "word = ? AND retired = 0", "patience"); n != 4 {
		t.Errorf("%d live forests, want a full pool of 4", n)
	}
}

func TestOpenRejectsNonPositivePoolSize(t *testing.T) {
	if _, err := Open(filepath.Join(t.TempDir(), "c.db"), "v1", 0); err == nil {
		t.Error("pool size 0 was accepted")
	}
}

// Rule: a pool is full once it holds poolSize forests of this word and
// max_hops; enrichment skips full pools.
func TestFullReportsAPoolAtPoolSize(t *testing.T) {
	ctx := context.Background()
	s := openTest(t, filepath.Join(t.TempDir(), "c.db"), "v1", 2)
	check := func(word string, hops int, want bool) {
		t.Helper()
		if full, err := s.Full(ctx, word, hops); err != nil || full != want {
			t.Fatalf("Full(%q, %d) = %v, %v; want %v", word, hops, full, err, want)
		}
	}
	check("patience", 3, false)
	if _, err := s.Add(ctx, "patience", 3, sampleForest("one")); err != nil {
		t.Fatal(err)
	}
	check("patience", 3, false)
	if _, err := s.Add(ctx, "patience", 3, sampleForest("two")); err != nil {
		t.Fatal(err)
	}
	check("patience", 3, true)
	check("patience", 2, false)
	check("dread", 3, false)
}

// Rule: List returns the pool for the word and hops, newest first, never more
// than poolSize.
func TestListReturnsThePoolNewestFirst(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "c.db")
	s := openTest(t, path, "v1", 2)
	if got, err := s.List(ctx, "patience", 3); err != nil || len(got) != 0 {
		t.Fatalf("empty pool: got %d forests, err %v; want none", len(got), err)
	}
	for _, line := range []string{"first", "second", "third"} {
		if _, err := s.Add(ctx, "patience", 3, sampleForest(line)); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.Add(ctx, "patience", 2, sampleForest("other hops")); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Add(ctx, "time", 3, sampleForest("other word")); err != nil {
		t.Fatal(err)
	}

	got, err := s.List(ctx, "patience", 3)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	var lines []string
	for _, f := range got {
		lines = append(lines, f.Endpoints[0].Line)
	}
	if want := []string{"third", "second"}; !reflect.DeepEqual(lines, want) {
		t.Errorf("lines = %v, want %v", lines, want)
	}
	third := sampleForest("third")
	third.ID = got[0].ID
	if got[0].ID == 0 || !reflect.DeepEqual(got[0], third) {
		t.Errorf("listed forest does not round-trip: %+v", got[0])
	}
}

func setCreatedAt(t *testing.T, s *Store, line, createdAt string) {
	t.Helper()
	res, err := s.db.Exec(`UPDATE forests SET created_at = ? WHERE body LIKE ?`, createdAt, `%"line":"`+line+`"%`)
	if err != nil {
		t.Fatalf("set created_at: %v", err)
	}
	if n, _ := res.RowsAffected(); n != 1 {
		t.Fatalf("set created_at for %q touched %d rows, want 1", line, n)
	}
}

// Rule: Stats reports each version's row count and created_at range, oldest
// version first.
func TestStatsGroupsByVersionOldestFirst(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "c.db")
	a := openTest(t, path, "vA", 9)
	b := openTest(t, path, "vB", 9)
	// A retired row still counts in Rows and shows again under Retired.
	if _, err := a.Add(ctx, "dread", 3, sampleForest("r")); err != nil {
		t.Fatal(err)
	}
	if _, err := a.db.Exec(`UPDATE forests SET retired = 1, created_at = '2026-10-21T09:00:00Z'`); err != nil {
		t.Fatal(err)
	}
	for _, add := range []struct {
		s    *Store
		word string
		line string
	}{{b, "grief", "b1"}, {a, "patience", "a1"}, {a, "patience", "a2"}} {
		if _, err := add.s.Add(ctx, add.word, 3, sampleForest(add.line)); err != nil {
			t.Fatal(err)
		}
	}
	setCreatedAt(t, a, "a1", "2026-10-20T08:00:00Z")
	setCreatedAt(t, a, "a2", "2026-10-21T08:00:00Z")
	setCreatedAt(t, b, "b1", "2026-10-19T08:00:00Z")

	got, err := a.Stats(ctx)
	if err != nil {
		t.Fatalf("Stats: %v", err)
	}
	want := []VersionStats{
		{Version: "vB", Rows: 1, Oldest: "2026-10-19T08:00:00Z", Newest: "2026-10-19T08:00:00Z"},
		{Version: "vA", Rows: 3, Retired: 1, Oldest: "2026-10-20T08:00:00Z", Newest: "2026-10-21T09:00:00Z"},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("Stats = %+v, want %+v", got, want)
	}
}

func TestStatsOnEmptyCacheIsEmpty(t *testing.T) {
	s := openTest(t, filepath.Join(t.TempDir(), "c.db"), "", 1)
	if got, err := s.Stats(context.Background()); err != nil || len(got) != 0 {
		t.Errorf("Stats = %+v, %v; want none", got, err)
	}
}

// seedClear fills a cache with four forests that differ by word and age.
func seedClear(t *testing.T) *Store {
	t.Helper()
	ctx := context.Background()
	s := openTest(t, filepath.Join(t.TempDir(), "c.db"), "v1", 9)
	for _, row := range []struct{ word, line, at string }{
		{"patience", "old-patience", "2026-10-21T23:59:59Z"},
		{"patience", "new-patience", "2026-10-22T00:00:00Z"},
		{"grief", "old-grief", "2026-10-01T00:00:00Z"},
		{"grief", "new-grief", "2026-11-01T00:00:00Z"},
	} {
		if _, err := s.Add(ctx, row.word, 3, sampleForest(row.line)); err != nil {
			t.Fatal(err)
		}
		setCreatedAt(t, s, row.line, row.at)
	}
	return s
}

// Rule: Before is a UTC calendar date; a row stamped before midnight starting
// that date is cleared, one stamped at or after it is kept.
func TestClearBeforeIsExclusiveAtUTCMidnight(t *testing.T) {
	ctx := context.Background()
	s := seedClear(t)
	n, err := s.Clear(ctx, ClearFilter{Before: "2026-10-22"})
	if err != nil || n != 2 {
		t.Fatalf("Clear = %d, %v; want 2 rows (old-patience, old-grief)", n, err)
	}
	if c := rows(t, s, `body LIKE '%"line":"old-patience"%'`); c != 0 {
		t.Error("the 23:59:59Z row was kept")
	}
	if c := rows(t, s, `body LIKE '%"line":"new-patience"%'`); c != 1 {
		t.Error("the 00:00:00Z row was cleared")
	}
}

// Rule: filters combine with AND; All clears every row.
func TestClearCombinesFiltersWithAnd(t *testing.T) {
	ctx := context.Background()
	s := seedClear(t)
	if n, err := s.Clear(ctx, ClearFilter{Word: "patience", Before: "2026-10-22"}); err != nil || n != 1 {
		t.Fatalf("word+before Clear = %d, %v; want 1", n, err)
	}
	if n, err := s.Clear(ctx, ClearFilter{Word: "grief"}); err != nil || n != 2 {
		t.Fatalf("word Clear = %d, %v; want 2", n, err)
	}
	if n, err := s.Clear(ctx, ClearFilter{All: true}); err != nil || n != 1 {
		t.Fatalf("all Clear = %d, %v; want the last 1", n, err)
	}
	if c := rows(t, s, "1 = 1"); c != 0 {
		t.Errorf("%d rows left after Clear All", c)
	}
}

// Rule: a clear without any filter deletes nothing, and a malformed date
// deletes nothing.
func TestClearRefusesNoFilterAndBadDate(t *testing.T) {
	ctx := context.Background()
	s := seedClear(t)
	for name, f := range map[string]ClearFilter{
		"no filter":    {},
		"bad date":     {Before: "22/10/2026"},
		"timestamp":    {Before: "2026-10-22T00:00:00Z"},
		"word and bad": {Word: "patience", Before: "soon"},
	} {
		if n, err := s.Clear(ctx, f); err == nil || n != 0 {
			t.Errorf("%s: Clear = %d, %v; want an error and 0", name, n, err)
		}
	}
	if c := rows(t, s, "1 = 1"); c != 4 {
		t.Errorf("%d rows left, want all 4 untouched", c)
	}
}

// Rule: clearing is idempotent; repeating it deletes nothing more.
func TestClearTwiceDeletesNothingSecondTime(t *testing.T) {
	ctx := context.Background()
	s := seedClear(t)
	f := ClearFilter{Word: "grief"}
	if n, err := s.Clear(ctx, f); err != nil || n != 2 {
		t.Fatalf("first Clear = %d, %v; want 2", n, err)
	}
	if n, err := s.Clear(ctx, f); err != nil || n != 0 {
		t.Errorf("second Clear = %d, %v; want 0", n, err)
	}
}

// Rule: the id on a forest always comes from its row, never from the stored
// body, so a forest that arrives carrying a stale id is still read back under
// the id Add returned.
func TestAddReturnsTheRowIDAndIgnoresAnIDInTheForest(t *testing.T) {
	ctx := context.Background()
	s := openTest(t, filepath.Join(t.TempDir(), "c.db"), "v1", 4)
	first, err := s.Add(ctx, "patience", 3, sampleForest("one"))
	if err != nil || first < 1 {
		t.Fatalf("first Add = %d, %v; want a positive id", first, err)
	}
	stale := sampleForest("two")
	stale.ID = 9999
	second, err := s.Add(ctx, "patience", 3, stale)
	if err != nil || second <= first {
		t.Fatalf("second Add = %d, %v; want an id above %d", second, err, first)
	}
	var body string
	if err := s.db.QueryRow(`SELECT body FROM forests WHERE id = ?`, second).Scan(&body); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(body, `"id":9999`) {
		t.Errorf("stored body keeps the caller's id: %s", body)
	}
	listed, err := s.List(ctx, "patience", 3)
	if err != nil || len(listed) != 2 || listed[0].ID != second || listed[1].ID != first {
		t.Errorf("List ids = %+v, err %v; want [%d %d]", listed, err, second, first)
	}
}

// addAt stores one forest and returns its id.
func addAt(t *testing.T, s *Store, word string, maxHops int) int64 {
	t.Helper()
	id, err := s.Add(context.Background(), word, maxHops, sampleForest("line for "+word))
	if err != nil {
		t.Fatalf("Add %s/%d: %v", word, maxHops, err)
	}
	return id
}

func retire(t *testing.T, s *Store, id int64) {
	t.Helper()
	if _, err := s.db.Exec(`UPDATE forests SET retired = 1 WHERE id = ?`, id); err != nil {
		t.Fatalf("retire %d: %v", id, err)
	}
}

// Rule: a word's stored depths are those with a live forest, each once,
// ascending.
func TestStoredHopsListsLiveDepthsAscending(t *testing.T) {
	s := openTest(t, filepath.Join(t.TempDir(), "c.db"), "v1", 4)
	for _, hops := range []int{4, 2, 4} {
		addAt(t, s, "patience", hops)
	}
	retire(t, s, addAt(t, s, "patience", 1))
	addAt(t, s, "anchor", 5)

	for word, want := range map[string][]int{"patience": {2, 4}, "anchor": {5}, "harbour": {}} {
		got, err := s.StoredHops(context.Background(), word)
		if err != nil || !reflect.DeepEqual(got, want) {
			t.Errorf("StoredHops(%s) = %#v, %v; want %#v", word, got, err, want)
		}
	}
}

func TestStoredHopsReportsAReadFailure(t *testing.T) {
	s := openTest(t, filepath.Join(t.TempDir(), "c.db"), "v1", 4)
	_ = s.Close()
	if got, err := s.StoredHops(context.Background(), "patience"); err == nil {
		t.Errorf("StoredHops on a closed store = %v, nil; want an error", got)
	}
}

// startAt pins the random source so every seek draws the id-th id of the
// range, and checks the size of the range it was asked for.
func startAt(t *testing.T, s *Store, id, wantSize int64) {
	t.Helper()
	s.randN = func(n int64) int64 {
		if n != wantSize {
			t.Errorf("random range = %d, want %d", n, wantSize)
		}
		return id - 1
	}
}

func sampleOf(t *testing.T, s *Store, exclude string, maxHops, n int) []Suggestion {
	t.Helper()
	got, err := s.Sample(context.Background(), exclude, maxHops, n)
	if err != nil {
		t.Fatalf("Sample: %v", err)
	}
	return got
}

// fiveWords stores one forest each, ids 1 to 5, all at depth 3.
func fiveWords(t *testing.T) *Store {
	t.Helper()
	s := openTest(t, filepath.Join(t.TempDir(), "c.db"), "v1", 4)
	for _, w := range []string{"anchor", "bridge", "candle", "dagger", "ember"} {
		addAt(t, s, w, 3)
	}
	return s
}

func TestSampleSeeksFromARandomIDAndWrapsRound(t *testing.T) {
	s := fiveWords(t)
	startAt(t, s, 4, 5)
	want := []Suggestion{{"dagger", 4, 3}, {"ember", 5, 3}, {"anchor", 1, 3}, {"bridge", 2, 3}}
	if got := sampleOf(t, s, "patience", 3, 4); !reflect.DeepEqual(got, want) {
		t.Errorf("Sample = %v, want %v", got, want)
	}
}

// Rule: a sample reads a bounded number of rows, counted across its seeks, and
// retired rows count: the bound is on reading, not on what is returned.
func TestSampleReadsAtMostTheScanCap(t *testing.T) {
	s := fiveWords(t)
	s.scanCap = 3

	startAt(t, s, 4, 5)
	// The first seek reads dagger, the second dagger again and then ember.
	want := []Suggestion{{"dagger", 4, 3}, {"ember", 5, 3}}
	if got := sampleOf(t, s, "patience", 3, 4); !reflect.DeepEqual(got, want) {
		t.Errorf("across seeks: Sample = %v, want %v", got, want)
	}

	retire(t, s, 1)
	retire(t, s, 2)
	startAt(t, s, 1, 5)
	want = []Suggestion{{"candle", 3, 3}}
	if got := sampleOf(t, s, "patience", 3, 4); !reflect.DeepEqual(got, want) {
		t.Errorf("past retired rows: Sample = %v, want %v", got, want)
	}
}

// Rule: suggestions are distinct live words other than the one asked for,
// each at least three letters long.
func TestSampleOffersDistinctOtherLiveWords(t *testing.T) {
	s := openTest(t, filepath.Join(t.TempDir(), "c.db"), "v1", 4)
	addAt(t, s, "patience", 3)              // 1: the word asked for
	addAt(t, s, "ox", 3)                    // 2: too short
	addAt(t, s, "elm", 3)                   // 3: just long enough
	addAt(t, s, "elm", 3)                   // 4: same word again
	retire(t, s, addAt(t, s, "harbour", 3)) // 5: retired
	addAt(t, s, "anchor", 3)                // 6
	startAt(t, s, 1, 6)

	want := []Suggestion{{"elm", 3, 3}, {"anchor", 6, 3}}
	if got := sampleOf(t, s, "patience", 3, 4); !reflect.DeepEqual(got, want) {
		t.Errorf("Sample = %v, want %v", got, want)
	}
	if got := sampleOf(t, s, "patience", 3, 1); !reflect.DeepEqual(got, want[:1]) {
		t.Errorf("Sample of one = %v, want %v", got, want[:1])
	}
}

// Rule: the requested depth wins; other depths are offered only when the walk
// finds nothing at it.
func TestSamplePrefersTheRequestedDepth(t *testing.T) {
	s := openTest(t, filepath.Join(t.TempDir(), "c.db"), "v1", 4)
	addAt(t, s, "anchor", 5) // 1
	addAt(t, s, "bridge", 5) // 2
	addAt(t, s, "bridge", 2) // 3
	addAt(t, s, "candle", 4) // 4
	startAt(t, s, 1, 4)

	want := []Suggestion{{"bridge", 3, 2}}
	if got := sampleOf(t, s, "patience", 2, 4); !reflect.DeepEqual(got, want) {
		t.Errorf("at depth: Sample = %v, want %v", got, want)
	}
	want = []Suggestion{{"anchor", 1, 5}, {"bridge", 2, 5}, {"candle", 4, 4}}
	if got := sampleOf(t, s, "patience", 1, 4); !reflect.DeepEqual(got, want) {
		t.Errorf("fallback: Sample = %v, want %v", got, want)
	}
}

func TestSampleOfAnEmptyStoreIsAnEmptyList(t *testing.T) {
	s := openTest(t, filepath.Join(t.TempDir(), "c.db"), "v1", 4)
	if got := sampleOf(t, s, "patience", 3, 4); !reflect.DeepEqual(got, []Suggestion{}) {
		t.Errorf("Sample = %#v, want an empty, non-nil list", got)
	}
}

// Rule: the default random source stays in range, so a small store always
// offers everything it has.
func TestSampleOfASmallStoreFindsEveryWordFromAnyStart(t *testing.T) {
	s := fiveWords(t)
	for range 40 {
		var words []string
		for _, sg := range sampleOf(t, s, "patience", 3, 9) {
			words = append(words, sg.Word)
		}
		slices.Sort(words)
		if want := []string{"anchor", "bridge", "candle", "dagger", "ember"}; !reflect.DeepEqual(words, want) {
			t.Fatalf("words = %v, want %v", words, want)
		}
	}
}

func TestSampleReportsAReadFailure(t *testing.T) {
	s := fiveWords(t)
	_ = s.Close()
	if got, err := s.Sample(context.Background(), "patience", 3, 4); err == nil {
		t.Errorf("Sample on a closed store = %v, nil; want an error", got)
	}
}

// bulkAdd inserts n live depth-3 forests of distinct words, ids 1 to n, and
// seeds the random source so a run repeats.
func bulkAdd(t *testing.T, n int) *Store {
	t.Helper()
	s := openTest(t, filepath.Join(t.TempDir(), "c.db"), "v1", 4)
	if _, err := s.db.Exec(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM seq WHERE i < ?)
		INSERT INTO forests (version, word, max_hops, body, created_at)
		SELECT 'v1', 'word' || i, 3, '{}', '2026-12-01T00:00:00Z' FROM seq`, n); err != nil {
		t.Fatalf("bulk insert: %v", err)
	}
	s.randN = rand.New(rand.NewPCG(7, 11)).Int64N
	return s
}

// Rule: each suggestion is found by its own random seek, so a sample is not a
// run of neighbouring rows.
func TestSamplePicksAreNotNeighbours(t *testing.T) {
	s := bulkAdd(t, 2000)
	neighbours := 0
	for range 100 {
		got := sampleOf(t, s, "patience", 3, 4)
		if len(got) != 4 {
			t.Fatalf("Sample = %v, want 4", got)
		}
		slices.SortFunc(got, func(a, b Suggestion) int { return int(a.ForestID - b.ForestID) })
		for i := 1; i < len(got); i++ {
			if got[i].ForestID == got[i-1].ForestID+1 {
				neighbours++
			}
		}
	}
	if neighbours > 5 {
		t.Errorf("%d neighbouring pairs in 100 samples, want hardly any", neighbours)
	}
}

// Rule: a hole in the ids, as clear -before leaves, does not send picks to the
// rows at its edges.
func TestSampleIsNotDrawnToTheEdgeOfAGap(t *testing.T) {
	for name, where := range map[string]string{
		"middle": "id BETWEEN 21 AND 1980",
		"start":  "id <= 1900",
	} {
		s := bulkAdd(t, 2000)
		if _, err := s.db.Exec("DELETE FROM forests WHERE " + where); err != nil {
			t.Fatal(err)
		}
		first := map[int64]int{}
		for range 300 {
			got := sampleOf(t, s, "patience", 3, 4)
			if len(got) != 4 {
				t.Fatalf("%s: Sample = %v, want 4", name, got)
			}
			first[got[0].ForestID]++
		}
		for id, times := range first {
			if times > 30 {
				t.Errorf("%s: row %d was the first pick %d times of 300", name, id, times)
			}
		}
		if len(first) < 30 {
			t.Errorf("%s: only %d different first picks", name, len(first))
		}
	}
}

// Rule: seeks are drawn between the lowest and highest id.
func TestSampleSeeksFromTheLowestID(t *testing.T) {
	s := fiveWords(t)
	if _, err := s.db.Exec(`DELETE FROM forests WHERE id <= 2`); err != nil {
		t.Fatal(err)
	}
	startAt(t, s, 1, 3)
	want := []Suggestion{{"candle", 3, 3}}
	if got := sampleOf(t, s, "patience", 3, 1); !reflect.DeepEqual(got, want) {
		t.Errorf("Sample = %v, want %v", got, want)
	}
}

// Rule: one seek walks only a short way for its row.
func TestSampleSeekIsShort(t *testing.T) {
	s := fiveWords(t)
	retire(t, s, 1)
	retire(t, s, 2)
	startAt(t, s, 1, 5)

	s.seekRows = 2
	if got := sampleOf(t, s, "patience", 3, 4); len(got) != 0 {
		t.Errorf("two rows a seek: Sample = %v, want none", got)
	}
	s.seekRows = 3
	want := []Suggestion{{"candle", 3, 3}}
	if got := sampleOf(t, s, "patience", 3, 1); !reflect.DeepEqual(got, want) {
		t.Errorf("three rows a seek: Sample = %v, want %v", got, want)
	}
}
