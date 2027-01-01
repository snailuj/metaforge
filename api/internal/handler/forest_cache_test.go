package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	"github.com/snailuj/metaforge/internal/forest"
	"github.com/snailuj/metaforge/internal/forestcache"
)

type fakeForestCache struct {
	pool              []forest.Forest
	readErr, writeErr error
	reads             int
	added             []forest.Forest
	readWord, addWord string
	readHops, addHops int
	full              bool
	fullErr           error
	listErr           error
	addID             int64                   // id Add reports; the add count when 0
	byID              map[int64]forest.Forest // forests ByID can open, live or retired
	byIDErr           error
	byIDCalls         int
	hopsErr           error
	sampleErr         error
}

func (c *fakeForestCache) StoredHops(context.Context, string) ([]int, error) {
	return []int{}, c.hopsErr
}

func (c *fakeForestCache) Sample(context.Context, string, int, int) ([]forestcache.Suggestion, error) {
	return []forestcache.Suggestion{}, c.sampleErr
}

func (c *fakeForestCache) ByID(_ context.Context, id int64) (forest.Forest, bool, error) {
	c.byIDCalls++
	if c.byIDErr != nil {
		return forest.Forest{}, false, c.byIDErr
	}
	f, ok := c.byID[id]
	return f, ok, nil
}

func (c *fakeForestCache) List(_ context.Context, word string, maxHops int) ([]forest.Forest, error) {
	c.readWord, c.readHops = word, maxHops
	if c.listErr != nil {
		return nil, c.listErr
	}
	return append([]forest.Forest{}, c.pool...), nil
}

func (c *fakeForestCache) Full(context.Context, string, int) (bool, error) { return c.full, c.fullErr }

func (c *fakeForestCache) Random(_ context.Context, word string, maxHops int) (forest.Forest, bool, error) {
	c.reads++
	c.readWord, c.readHops = word, maxHops
	if c.readErr != nil || len(c.pool) == 0 {
		return forest.Forest{}, false, c.readErr
	}
	return c.pool[0], true, nil
}

func (c *fakeForestCache) Add(_ context.Context, word string, maxHops int, f forest.Forest) (int64, error) {
	c.addWord, c.addHops = word, maxHops
	if c.writeErr != nil {
		return 0, c.writeErr
	}
	c.added = append(c.added, f)
	if c.addID != 0 {
		return c.addID, nil
	}
	return int64(len(c.added)), nil
}

func forestWithID(id int64, line string) forest.Forest {
	f := forestWithLine(line)
	f.ID = id
	return f
}

func forestWithLine(line string) forest.Forest {
	return forest.Forest{
		Source: "patience", MaxHops: 3,
		Nodes:     []forest.Node{{ID: "patience", Word: "patience", Role: forest.RoleSource}},
		Endpoints: []forest.Endpoint{{ID: "seed vault", Path: []string{"patience", "seed vault"}, Line: line}},
	}
}

func decodeForest(t *testing.T, body []byte) forest.Forest {
	t.Helper()
	var f forest.Forest
	if err := json.Unmarshal(body, &f); err != nil {
		t.Fatalf("body is not a forest: %v", err)
	}
	return f
}

// Rule: a hit spends nothing: no generator call and no limiter slot, so a
// spent per-minute budget still serves cached forests.
func TestForestCacheHitSkipsGeneratorAndLimiter(t *testing.T) {
	gen := &fakeForestGen{forest: forestWithLine("fresh")}
	cache := &fakeForestCache{pool: []forest.Forest{forestWithLine("cached")}}
	h := newForestTestHandler(gen, 1, 1)
	h.Cache = cache

	for i := range 3 {
		w := getForest(h, "word=Patience&max_hops=2")
		if w.Code != http.StatusOK || w.Header().Get("X-Forest-Cache") != "hit" {
			t.Fatalf("request %d: status %d cache %q", i, w.Code, w.Header().Get("X-Forest-Cache"))
		}
		if got := decodeForest(t, w.Body.Bytes()); got.Endpoints[0].Line != "cached" {
			t.Errorf("served %q, want the cached forest", got.Endpoints[0].Line)
		}
	}
	if gen.called != 0 || cache.readWord != "patience" || cache.readHops != 2 {
		t.Errorf("gen called %d times; cache read %q/%d", gen.called, cache.readWord, cache.readHops)
	}
}

func TestForestCacheMissGeneratesAndStores(t *testing.T) {
	gen := &fakeForestGen{forest: forestWithLine("fresh")}
	cache := &fakeForestCache{}
	h := newForestTestHandler(gen, 4, 30)
	h.Cache = cache

	w := getForest(h, "word=Patience")
	if w.Code != http.StatusOK || w.Header().Get("X-Forest-Cache") != "miss" || gen.called != 1 {
		t.Fatalf("status %d cache %q gen %d", w.Code, w.Header().Get("X-Forest-Cache"), gen.called)
	}
	if len(cache.added) != 1 || !reflect.DeepEqual(cache.added[0], gen.forest) || cache.addWord != "patience" || cache.addHops != 3 {
		t.Errorf("stored %d forests under %q/%d", len(cache.added), cache.addWord, cache.addHops)
	}
}

// Rule: New forest (fresh=1) always generates, and its forest joins the pool.
func TestForestFreshSkipsLookupButStores(t *testing.T) {
	gen := &fakeForestGen{forest: forestWithLine("fresh")}
	cache := &fakeForestCache{pool: []forest.Forest{forestWithLine("cached")}}
	h := newForestTestHandler(gen, 4, 30)
	h.Cache = cache

	w := getForest(h, "word=patience&fresh=1")
	if w.Code != http.StatusOK || w.Header().Get("X-Forest-Cache") != "fresh" {
		t.Fatalf("status %d cache %q", w.Code, w.Header().Get("X-Forest-Cache"))
	}
	if cache.reads != 0 || gen.called != 1 || len(cache.added) != 1 {
		t.Errorf("reads=%d gen=%d added=%d, want 0, 1, 1", cache.reads, gen.called, len(cache.added))
	}
	if got := decodeForest(t, w.Body.Bytes()); got.Endpoints[0].Line != "fresh" {
		t.Errorf("served %q, want the fresh forest", got.Endpoints[0].Line)
	}
}

// Rule: only a forest with endpoints is worth serving again.
func TestForestEmptyOrFailedForestsAreNotStored(t *testing.T) {
	empty := forest.Forest{Source: "patience", MaxHops: 3, Nodes: []forest.Node{{ID: "patience", Word: "patience", Role: forest.RoleSource}}}
	for name, gen := range map[string]*fakeForestGen{
		"empty":  {forest: empty},
		"failed": {err: errors.New("generate: boom")},
	} {
		cache := &fakeForestCache{}
		h := newForestTestHandler(gen, 4, 30)
		h.Cache = cache
		getForest(h, "word=patience")
		if len(cache.added) != 0 {
			t.Errorf("%s forest was stored", name)
		}
	}
}

// Rule: the cache is best-effort; its failures never fail the request.
func TestForestCacheErrorsDegradeToGenerating(t *testing.T) {
	gen := &fakeForestGen{forest: forestWithLine("fresh")}
	cache := &fakeForestCache{readErr: errors.New("disk gone"), writeErr: errors.New("disk gone")}
	h := newForestTestHandler(gen, 4, 30)
	h.Cache = cache

	w := getForest(h, "word=patience")
	if w.Code != http.StatusOK || gen.called != 1 {
		t.Errorf("status %d gen %d, want a generated 200", w.Code, gen.called)
	}
	if got := decodeForest(t, w.Body.Bytes()); got.Endpoints[0].Line != "fresh" {
		t.Errorf("served %q", got.Endpoints[0].Line)
	}
}

// Rule: without an API key the cache still serves what it holds; only a
// miss or a fresh request answers 503.
func TestForestUnconfiguredServesCacheHits(t *testing.T) {
	cache := &fakeForestCache{pool: []forest.Forest{forestWithLine("cached")}}
	h := newForestTestHandler(nil, 4, 30)
	h.Cache = cache

	if w := getForest(h, "word=patience"); w.Code != http.StatusOK {
		t.Errorf("hit without a key: status %d, want 200", w.Code)
	}
	if w := getForest(h, "word=patience&fresh=1"); w.Code != http.StatusServiceUnavailable {
		t.Errorf("fresh without a key: status %d, want 503", w.Code)
	}
	cache.pool = nil
	if w := getForest(h, "word=patience"); w.Code != http.StatusServiceUnavailable {
		t.Errorf("miss without a key: status %d, want 503", w.Code)
	}
}

// Property: every answer that carries a forest names it by the id of the saved
// row it came from, whichever path served it; a forest that was not saved has
// no id at all.
func TestForestAnswersCarryTheSavedRowID(t *testing.T) {
	type answer struct {
		name string
		get  func(h *ForestHandler) forest.Forest
	}
	jsonAnswer := func(query string) func(h *ForestHandler) forest.Forest {
		return func(h *ForestHandler) forest.Forest {
			return decodeForest(t, getForest(h, query).Body.Bytes())
		}
	}
	doneAnswer := func(query string) func(h *ForestHandler) forest.Forest {
		return func(h *ForestHandler) forest.Forest {
			evs, _ := parseSSE(t, getForestStream(h, query).Body.String())
			last := evs[len(evs)-1]
			if last.name != "done" {
				t.Fatalf("last event %q, want done", last.name)
			}
			return decodeForest(t, []byte(last.data))
		}
	}
	enrichmentAnswer := func(h *ForestHandler) forest.Forest {
		r := httptest.NewRequest("GET", "/forge/forest?word=patience&fresh=1", nil)
		r.Header.Set("X-Metaforge-Origin", enrichmentOrigin)
		w := httptest.NewRecorder()
		h.HandleForest(w, r)
		if w.Header().Get("X-Forest-Pool") != "full" {
			t.Fatalf("X-Forest-Pool = %q: the case did not take the pool path", w.Header().Get("X-Forest-Pool"))
		}
		return decodeForest(t, w.Body.Bytes())
	}
	newGen := func() *fakeStreamGen {
		return &fakeStreamGen{events: streamEvents(), fakeForestGen: fakeForestGen{forest: forestWithLine("fresh")}}
	}
	cases := []struct {
		name   string
		cache  *fakeForestCache
		get    func(h *ForestHandler) forest.Forest
		wantID int64
	}{
		{"JSON cache hit", &fakeForestCache{pool: []forest.Forest{forestWithID(7, "cached")}}, jsonAnswer("word=patience"), 7},
		{"stream cache hit", &fakeForestCache{pool: []forest.Forest{forestWithID(8, "cached")}}, doneAnswer("word=patience"), 8},
		{"JSON generated", &fakeForestCache{addID: 42}, jsonAnswer("word=patience"), 42},
		{"stream generated", &fakeForestCache{addID: 43}, doneAnswer("word=patience"), 43},
		{"JSON pool answer when the pool is full", &fakeForestCache{pool: []forest.Forest{forestWithID(9, "cached")}, full: true}, enrichmentAnswer, 9},
		{"JSON write failed", &fakeForestCache{writeErr: errors.New("disk full")}, jsonAnswer("word=patience"), 0},
		{"stream write failed", &fakeForestCache{writeErr: errors.New("disk full")}, doneAnswer("word=patience"), 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := newForestTestHandler(newGen(), 4, 30)
			h.Cache = tc.cache
			if got := tc.get(h); got.ID != tc.wantID {
				t.Errorf("id = %d, want %d", got.ID, tc.wantID)
			}
			for _, f := range tc.cache.added {
				if f.ID != 0 {
					t.Errorf("forest handed to Add already carries id %d", f.ID)
				}
			}
		})
	}
}

// Property: a forest too empty to save has no id, so a link never names it.
func TestForestEmptyForestHasNoID(t *testing.T) {
	empty := forest.Forest{Source: "patience", MaxHops: 3, Nodes: []forest.Node{{ID: "patience", Word: "patience", Role: forest.RoleSource}}}
	h := newForestTestHandler(&fakeForestGen{forest: empty}, 4, 30)
	h.Cache = &fakeForestCache{addID: 42}
	w := getForest(h, "word=patience")
	var top map[string]json.RawMessage
	if err := json.Unmarshal(w.Body.Bytes(), &top); err != nil {
		t.Fatalf("body is not a JSON object: %v", err)
	}
	if id, has := top["id"]; has {
		t.Errorf("body names id %s for an unsaved forest", id)
	}
}
