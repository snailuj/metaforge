package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func serveLookups(t *testing.T, h *Handler, words ...string) *httptest.ResponseRecorder {
	t.Helper()
	q := url.Values{"word": words}
	w := httptest.NewRecorder()
	h.HandleLookups(w, httptest.NewRequest("GET", "/thesaurus/lookups?"+q.Encode(), nil))
	return w
}

// Rule: one batch request answers exactly what the single lookups would,
// word by word: a found word gives the same result, a word not found is
// listed as missing, and a repeated word is looked up once.
func TestLookupsMatchesSingleLookups(t *testing.T) {
	h, err := NewHandler(testDBPath)
	if err != nil {
		t.Skipf("skipping: cannot open test DB: %v", err)
	}
	defer h.Close()

	w := serveLookups(t, h, "fire", " Anger ", "xyzzy12345", "fire")
	if w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body.String())
	}
	var got LookupsResponse
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Results) != 2 || got.Results[0].Word != "fire" || got.Results[1].Word != "anger" {
		t.Fatalf("results %v, want fire then anger once each", wordsOf(got))
	}
	if len(got.Missing) != 1 || got.Missing[0] != "xyzzy12345" {
		t.Errorf("missing = %v, want [xyzzy12345]", got.Missing)
	}

	for i, word := range []string{"fire", "anger"} {
		single := httptest.NewRecorder()
		h.HandleLookup(single, httptest.NewRequest("GET", "/thesaurus/lookup?word="+word, nil))
		batched, _ := json.Marshal(got.Results[i])
		if strings.TrimSpace(single.Body.String()) != string(batched) {
			t.Errorf("%s: batch result differs from the single lookup", word)
		}
	}
}

func wordsOf(r LookupsResponse) []string {
	out := make([]string, len(r.Results))
	for i, res := range r.Results {
		out[i] = res.Word
	}
	return out
}

// Rule: a batch must name 1 to MaxLookupsWords distinct words; anything
// else is a 400 before any database work.
func TestLookupsRejectsEmptyAndOversizedBatches(t *testing.T) {
	h := &Handler{} // no database: a rejected batch must not reach it
	if w := serveLookups(t, h); w.Code != http.StatusBadRequest {
		t.Errorf("no words: %d, want 400", w.Code)
	}
	if w := serveLookups(t, h, " ", ""); w.Code != http.StatusBadRequest {
		t.Errorf("blank words only: %d, want 400", w.Code)
	}
	many := make([]string, MaxLookupsWords+1)
	for i := range many {
		many[i] = fmt.Sprintf("w%d", i)
	}
	if w := serveLookups(t, h, many...); w.Code != http.StatusBadRequest {
		t.Errorf("%d words: %d, want 400", len(many), w.Code)
	}
}

// Rule: the cost charged to the visitor is the number of distinct words the
// batch will look up, and never below 1.
func TestLookupsCostCountsDistinctWords(t *testing.T) {
	cases := map[string]int{
		"":                           1,
		"word=a":                     1,
		"word=a&word=b&word=A":       2,
		"word=a&word=b&word=c&word=": 3,
	}
	for query, want := range cases {
		r := httptest.NewRequest("GET", "/thesaurus/lookups?"+query, nil)
		if got := LookupsCost(r); got != want {
			t.Errorf("%q: cost %d, want %d", query, got, want)
		}
	}
}
