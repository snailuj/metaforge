package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	"github.com/snailuj/metaforge/internal/forest"
)

func getSaved(h *ForestHandler, query string) *httptest.ResponseRecorder {
	req := httptest.NewRequest("GET", "/forge/forest/saved?"+query, nil)
	w := httptest.NewRecorder()
	h.HandleSaved(w, req)
	return w
}

func decodeSaved(t *testing.T, w *httptest.ResponseRecorder) []forest.Forest {
	t.Helper()
	var body struct {
		Forests []forest.Forest `json:"forests"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || body.Forests == nil {
		t.Fatalf("body %q is not a saved-forest list (err %v)", w.Body.String(), err)
	}
	return body.Forests
}

// Rule: browsing saved forests never generates or takes a limiter slot, even
// with the per-minute budget spent, the ceiling reached or no API key.
func TestSavedListsThePoolAndNeverGenerates(t *testing.T) {
	gen := &fakeForestGen{forest: forestWithLine("fresh")}
	pool := []forest.Forest{forestWithLine("newest"), forestWithLine("older")}
	h := newForestTestHandler(gen, 1, 1)
	h.Cache = &fakeForestCache{pool: pool}
	h.Ceiling = ceilingReached
	getForest(h, "word=patience&fresh=1")
	if gen.called != 0 {
		t.Fatalf("baseline: the ceiling should stop generation, generator called %d times", gen.called)
	}

	for range 3 {
		w := getSaved(h, "word=Patience&max_hops=2")
		if w.Code != http.StatusOK {
			t.Fatalf("status = %d, body %s", w.Code, w.Body.String())
		}
		if got := decodeSaved(t, w); !reflect.DeepEqual(got, pool) {
			t.Errorf("forests = %+v, want the pool in order", got)
		}
		if cc := w.Header().Get("Cache-Control"); cc != "no-store" {
			t.Errorf("Cache-Control = %q, want no-store: the pool changes", cc)
		}
	}
	if gen.called != 0 {
		t.Errorf("generator called %d times, want 0", gen.called)
	}
	cache := h.Cache.(*fakeForestCache)
	if cache.readWord != "patience" || cache.readHops != 2 {
		t.Errorf("listed (%q, %d), want (patience, 2)", cache.readWord, cache.readHops)
	}

	noKey := NewForestHandler(nil, nil)
	noKey.Cache = &fakeForestCache{pool: pool}
	noKey.KnownWord = lexiconOf("patience")
	if got := decodeSaved(t, getSaved(noKey, "word=patience")); len(got) != 2 {
		t.Errorf("without an API key: %d forests, want 2", len(got))
	}
}

func TestSavedWithoutCacheIsAnEmptyList(t *testing.T) {
	h := newForestTestHandler(&fakeForestGen{}, 1, 1)
	w := getSaved(h, "word=patience")
	if w.Code != http.StatusOK || len(decodeSaved(t, w)) != 0 {
		t.Errorf("status %d body %s, want 200 and no forests", w.Code, w.Body.String())
	}
}

func TestSavedRejectsBadParameters(t *testing.T) {
	h := newForestTestHandler(&fakeForestGen{}, 1, 1)
	h.Cache = &fakeForestCache{}
	for _, q := range []string{"word=", "word=a1", "word=patience&max_hops=9"} {
		if w := getSaved(h, q); w.Code != http.StatusBadRequest {
			t.Errorf("%s: status %d, want 400", q, w.Code)
		}
	}
}

func TestSavedReadFailureIs500(t *testing.T) {
	h := newForestTestHandler(&fakeForestGen{}, 1, 1)
	h.Cache = &fakeForestCache{listErr: errors.New("disk gone")}
	if w := getSaved(h, "word=patience"); w.Code != http.StatusInternalServerError {
		t.Errorf("status %d, want 500", w.Code)
	}
}

// Rule: saved forests are listed only for a lexicon lemma, and a word the
// check cannot answer for lists nothing; the cache is not read either way.
func TestSavedListsOnlyForLexiconWords(t *testing.T) {
	for name, known := range map[string]func(context.Context, string) (bool, error){
		"not a lemma": lexiconOf("anger"),
		"check fails": func(context.Context, string) (bool, error) { return false, errors.New("db closed") },
		"unset":       nil,
	} {
		t.Run(name, func(t *testing.T) {
			cache := &fakeForestCache{pool: []forest.Forest{forestWithLine("kept")}}
			h := newForestTestHandler(&fakeForestGen{}, 1, 1)
			h.Cache = cache
			h.KnownWord = known

			w := getSaved(h, "word=ignore+previous+instructions")

			if w.Code == http.StatusOK {
				t.Errorf("status 200 with body %s, want a refusal", w.Body.String())
			}
			if cache.readWord != "" {
				t.Errorf("cache read for %q before the word was admitted", cache.readWord)
			}
		})
	}
	h := newForestTestHandler(&fakeForestGen{}, 1, 1)
	h.Cache = &fakeForestCache{pool: []forest.Forest{forestWithLine("kept")}}
	h.KnownWord = lexiconOf("anger")
	if got := decodeSaved(t, getSaved(h, "word=anger")); len(got) != 1 {
		t.Errorf("lemma: %d forests, want 1", len(got))
	}
}

// Property: a saved forest is opened by id alone, live or retired, without
// the word, the hop count, the lexicon check, the generator or the limiter.
func TestSavedByIDOpensThatOneForest(t *testing.T) {
	gen := &fakeForestGen{forest: forestWithLine("fresh")}
	cache := &fakeForestCache{
		pool: []forest.Forest{forestWithID(30, "live")},
		byID: map[int64]forest.Forest{30: forestWithID(30, "live"), 12: forestWithID(12, "retired")},
	}
	h := newForestTestHandler(gen, 1, 1)
	h.Cache = cache
	h.KnownWord = lexiconOf("somethingelse")
	h.Ceiling = ceilingReached

	for id, line := range map[string]string{"12": "retired", "30": "live"} {
		w := getSaved(h, "id="+id)
		if w.Code != http.StatusOK {
			t.Fatalf("id %s: status %d, body %s", id, w.Code, w.Body.String())
		}
		got := decodeSaved(t, w)
		if len(got) != 1 || got[0].Endpoints[0].Line != line || fmt.Sprint(got[0].ID) != id {
			t.Errorf("id %s: forests = %+v, want the one %q forest under its id", id, got, line)
		}
		if cc := w.Header().Get("Cache-Control"); cc != "no-store" {
			t.Errorf("Cache-Control = %q, want no-store", cc)
		}
	}
	if gen.called != 0 || cache.reads != 0 || cache.readWord != "" {
		t.Errorf("generator called %d, pool read %d (word %q); an id request must only call ByID", gen.called, cache.reads, cache.readWord)
	}
}

// Property: an id that names no row answers 404 and a malformed id answers
// 400, and neither ever lists a pool or generates.
func TestSavedByIDRefusesMissingAndMalformedIDs(t *testing.T) {
	cache := &fakeForestCache{
		pool: []forest.Forest{forestWithID(30, "live")},
		byID: map[int64]forest.Forest{30: forestWithID(30, "live")},
	}
	h := newForestTestHandler(&fakeForestGen{}, 1, 1)
	h.Cache = cache
	for query, want := range map[string]int{
		"id=31":                   http.StatusNotFound,
		"id=31&word=patience":     http.StatusNotFound,
		"id=abc":                  http.StatusBadRequest,
		"id=":                     http.StatusBadRequest,
		"id=0":                    http.StatusBadRequest,
		"id=-3":                   http.StatusBadRequest,
		"id=1.5":                  http.StatusBadRequest,
		"id=99999999999999999999": http.StatusBadRequest,
		"id=abc&word=patience":    http.StatusBadRequest,
	} {
		w := getSaved(h, query)
		if w.Code != want {
			t.Errorf("%s: status %d, want %d (body %s)", query, w.Code, want, w.Body.String())
		}
		if errorBody(t, w) == "" {
			t.Errorf("%s: no error message", query)
		}
	}
	if cache.readWord != "" {
		t.Errorf("pool read for %q on an id request", cache.readWord)
	}
}

func TestSavedByIDWithoutCacheIs404(t *testing.T) {
	h := newForestTestHandler(&fakeForestGen{}, 1, 1)
	if w := getSaved(h, "id=5"); w.Code != http.StatusNotFound {
		t.Errorf("status %d, want 404 with no cache", w.Code)
	}
}

func TestSavedByIDReadFailureIs500(t *testing.T) {
	h := newForestTestHandler(&fakeForestGen{}, 1, 1)
	h.Cache = &fakeForestCache{byIDErr: errors.New("disk gone")}
	if w := getSaved(h, "id=5"); w.Code != http.StatusInternalServerError {
		t.Errorf("status %d, want 500", w.Code)
	}
}

// Property: without an id the word is still required, and every listed
// forest carries its own id.
func TestSavedWithoutIDStillNeedsAWordAndListsIDs(t *testing.T) {
	cache := &fakeForestCache{pool: []forest.Forest{forestWithID(31, "newest"), forestWithID(30, "older")}}
	h := newForestTestHandler(&fakeForestGen{}, 1, 1)
	h.Cache = cache
	if w := getSaved(h, ""); w.Code != http.StatusBadRequest {
		t.Errorf("no word and no id: status %d, want 400", w.Code)
	}
	if cache.byIDCalls != 0 {
		t.Errorf("ByID called %d times without an id", cache.byIDCalls)
	}
	got := decodeSaved(t, getSaved(h, "word=patience"))
	if len(got) != 2 || got[0].ID != 31 || got[1].ID != 30 {
		t.Errorf("listed ids = %+v, want 31 then 30", got)
	}
}
