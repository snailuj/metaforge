package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/snailuj/metaforge/internal/forestcache"
)

const (
	unconfiguredMsg  = "metaphor forest is not configured on this server"
	ceilingMsg       = "new metaphor forests are paused for now; forests already made still load, try again later"
	unconfiguredBody = `{"error":"` + unconfiguredMsg + `"}` + "\n"
	ceilingBody      = `{"error":"` + ceilingMsg + `"}` + "\n"
)

var asStream = map[string]string{"Accept": "text/event-stream"}

type stored struct {
	word string
	hops int
}

// storedCache is a real cache holding one forest per entry, ids from 1.
func storedCache(t *testing.T, entries ...stored) *forestcache.Store {
	t.Helper()
	s, err := forestcache.Open(filepath.Join(t.TempDir(), "c.db"), "v1", 4)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = s.Close() })
	for _, e := range entries {
		if _, err := s.Add(context.Background(), e.word, e.hops, forestWithLine("stored "+e.word)); err != nil {
			t.Fatalf("Add %s: %v", e.word, err)
		}
	}
	return s
}

// wantRefusal checks a refusal's whole JSON, with try sorted by word since the
// walk starts at a random row.
func wantRefusal(t *testing.T, w *httptest.ResponseRecorder, status int, want string) {
	t.Helper()
	if w.Code != status {
		t.Fatalf("status %d, want %d (body %q)", w.Code, status, w.Body.String())
	}
	if ct, cc := w.Header().Get("Content-Type"), w.Header().Get("Cache-Control"); ct != "application/json" || cc != "no-store" {
		t.Errorf("Content-Type %q, Cache-Control %q", ct, cc)
	}
	var body struct {
		Error      string                   `json:"error"`
		Reason     string                   `json:"reason"`
		StoredHops []int                    `json:"stored_hops"`
		Try        []forestcache.Suggestion `json:"try"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("body %q: %v", w.Body.String(), err)
	}
	slices.SortFunc(body.Try, func(a, b forestcache.Suggestion) int { return strings.Compare(a.Word, b.Word) })
	got, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != want {
		t.Errorf("body\n got %s\nwant %s", got, want)
	}
}

func refusalHandler(cache ForestCache) *ForestHandler {
	h := newForestTestHandler(nil, 4, 30)
	h.Cache = cache
	return h
}

// Rule: a word with nothing stored is "not_stored", with other words to try at
// the requested depth, however the client asked.
func TestForestRefusalForAnUnstoredWord(t *testing.T) {
	h := refusalHandler(storedCache(t, stored{"anchor", 3}, stored{"bridge", 2}, stored{"candle", 3}))
	want := `{"error":"` + unconfiguredMsg + `","reason":"not_stored","stored_hops":[],` +
		`"try":[{"word":"anchor","forest_id":1,"max_hops":3},{"word":"candle","forest_id":3,"max_hops":3}]}`

	for _, hdr := range []map[string]string{nil, asStream} {
		wantRefusal(t, getForestWith(h, "word=patience", hdr), http.StatusServiceUnavailable, want)
		wantRefusal(t, getForestWith(h, "word=patience&fresh=1", hdr), http.StatusServiceUnavailable, want)
	}
}

// Rule: New forest on a stored word is "no_new_forests".
func TestForestRefusalForNewForestOnAStoredWord(t *testing.T) {
	h := refusalHandler(storedCache(t, stored{"patience", 3}, stored{"anchor", 3}))
	want := `{"error":"` + unconfiguredMsg + `","reason":"no_new_forests","stored_hops":[3],` +
		`"try":[{"word":"anchor","forest_id":2,"max_hops":3}]}`

	for _, hdr := range []map[string]string{nil, asStream} {
		wantRefusal(t, getForestWith(h, "word=patience&fresh=1", hdr), http.StatusServiceUnavailable, want)
	}
}

// Rule: a word stored only at other depths is "not_stored" and names them,
// ascending; suggestions fall back to any depth when none is at this one.
func TestForestRefusalForAWordStoredAtOtherDepths(t *testing.T) {
	h := refusalHandler(storedCache(t, stored{"patience", 4}, stored{"patience", 2}, stored{"anchor", 5}))
	want := `{"error":"` + unconfiguredMsg + `","reason":"not_stored","stored_hops":[2,4],` +
		`"try":[{"word":"anchor","forest_id":3,"max_hops":5}]}`

	wantRefusal(t, getForestWith(h, "word=patience&max_hops=3", nil), http.StatusServiceUnavailable, want)
}

func TestForestRefusalOffersAtMostFourWords(t *testing.T) {
	h := refusalHandler(storedCache(t, stored{"anchor", 3}, stored{"bridge", 3}, stored{"candle", 3},
		stored{"dagger", 3}, stored{"ember", 3}, stored{"fable", 3}))

	w := getForestWith(h, "word=patience", nil)
	var body struct {
		Try []forestcache.Suggestion `json:"try"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || len(body.Try) != 4 {
		t.Errorf("try = %v (err %v), want 4 words", body.Try, err)
	}
}

// Rule: past the ceiling with nothing pooled, the 429 keeps its headers and
// text and carries the same fields.
func TestForestRefusalAtTheCeiling(t *testing.T) {
	gen := &fakeForestGen{}
	h := newForestTestHandler(gen, 4, 30)
	h.Cache = storedCache(t, stored{"anchor", 3})
	h.Ceiling = ceilingReached
	want := `{"error":"` + ceilingMsg + `","reason":"not_stored","stored_hops":[],` +
		`"try":[{"word":"anchor","forest_id":1,"max_hops":3}]}`

	for _, hdr := range []map[string]string{nil, asStream} {
		w := getForestWith(h, "word=patience", hdr)
		wantRefusal(t, w, http.StatusTooManyRequests, want)
		if w.Header().Get("Retry-After") != "3600" || w.Header().Get("X-Forest-Budget") != "ceiling" {
			t.Errorf("Retry-After %q, X-Forest-Budget %q", w.Header().Get("Retry-After"), w.Header().Get("X-Forest-Budget"))
		}
	}
	if gen.called != 0 {
		t.Errorf("generator called %d times past the ceiling", gen.called)
	}
}

func TestForestRefusalWithAnEmptyStore(t *testing.T) {
	want := `{"error":"` + unconfiguredMsg + `","reason":"not_stored","stored_hops":[],"try":[]}`
	w := getForest(refusalHandler(storedCache(t)), "word=patience")
	wantRefusal(t, w, http.StatusServiceUnavailable, want)
	// The client reads both as lists, so neither may be null.
	if !strings.Contains(w.Body.String(), `"stored_hops":[],"try":[]`) {
		t.Errorf("body %q", w.Body.String())
	}
}

// Rule: with no cache there is nothing to suggest, and the answers are today's.
func TestForestRefusalWithoutACacheIsUnchanged(t *testing.T) {
	unconfigured := newForestTestHandler(nil, 4, 30)
	ceiling := newForestTestHandler(&fakeForestGen{}, 4, 30)
	ceiling.Ceiling = ceilingReached

	for _, hdr := range []map[string]string{nil, asStream} {
		for _, c := range []struct {
			h      *ForestHandler
			status int
			body   string
		}{
			{unconfigured, http.StatusServiceUnavailable, unconfiguredBody},
			{ceiling, http.StatusTooManyRequests, ceilingBody},
		} {
			w := getForestWith(c.h, "word=patience", hdr)
			if w.Code != c.status || w.Body.String() != c.body || w.Header().Get("Cache-Control") != "" {
				t.Errorf("status %d body %q Cache-Control %q", w.Code, w.Body.String(), w.Header().Get("Cache-Control"))
			}
		}
	}
}

// Rule: when any lookup behind the extra fields fails, the refusal is today's:
// it is never hidden, and an unreadable cache claims nothing about the word.
func TestForestRefusalWhenTheStoreFails(t *testing.T) {
	boom := errors.New("disk gone")
	for name, cache := range map[string]*fakeForestCache{
		"read":        {readErr: boom},
		"stored hops": {hopsErr: boom},
		"sample":      {sampleErr: boom},
	} {
		h := refusalHandler(cache)
		for _, hdr := range []map[string]string{nil, asStream} {
			w := getForestWith(h, "word=patience", hdr)
			if w.Code != http.StatusServiceUnavailable || w.Body.String() != unconfiguredBody {
				t.Errorf("%s: status %d body %q", name, w.Code, w.Body.String())
			}
			if cc := w.Header().Get("Cache-Control"); cc != "no-store" {
				t.Errorf("%s: Cache-Control %q", name, cc)
			}
		}
	}
}

// Rule: without an API key a stored word still streams, as one done event.
func TestForestStoredWordStreamsWithoutAKey(t *testing.T) {
	h := refusalHandler(storedCache(t, stored{"patience", 3}))

	w := getForestWith(h, "word=patience", asStream)
	if w.Code != http.StatusOK || w.Header().Get("Content-Type") != "text/event-stream" || w.Header().Get("X-Forest-Cache") != "hit" {
		t.Fatalf("status %d Content-Type %q cache %q", w.Code, w.Header().Get("Content-Type"), w.Header().Get("X-Forest-Cache"))
	}
	body := w.Body.String()
	data, ok := strings.CutPrefix(body, "event: done\ndata: ")
	if !ok || strings.Count(body, "event: ") != 1 || !strings.HasSuffix(data, "\n\n") {
		t.Fatalf("stream = %q, want a single done event", body)
	}
	if got := decodeForest(t, []byte(data)); got.ID != 1 || got.Endpoints[0].Line != "stored patience" {
		t.Errorf("done forest id %d line %q", got.ID, got.Endpoints[0].Line)
	}
}
