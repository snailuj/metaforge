package handler

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/snailuj/metaforge/internal/thesaurus"
)

// MaxLookupsWords caps one batch. A search's glimpse wave is at most about 70
// nearby words ("run" has 68) and a click adds up to 30, so 100 covers one
// wave while bounding how long a batch holds its database slot.
const MaxLookupsWords = 100

// LookupsResponse is the JSON response for /thesaurus/lookups. Results keep
// the order the words were asked in; Missing lists words with no senses.
type LookupsResponse struct {
	Results []*thesaurus.LookupResult `json:"results"`
	Missing []string                  `json:"missing"`
}

// lookupsWords returns the distinct, normalised, non-blank words of the
// request in the order first asked. Normalising here, as GetLookup does,
// makes "Fire" and "fire" one lookup.
func lookupsWords(r *http.Request) []string {
	seen := map[string]struct{}{}
	var words []string
	for _, raw := range r.URL.Query()["word"] {
		word := strings.ToLower(strings.TrimSpace(raw))
		if _, dup := seen[word]; dup || word == "" {
			continue
		}
		seen[word] = struct{}{}
		words = append(words, word)
	}
	return words
}

// LookupsCost is what a batch charges the visitor's lookup allowance: one per
// distinct word, as if each were asked singly, so batching never widens it.
func LookupsCost(r *http.Request) int {
	return max(1, min(len(lookupsWords(r)), MaxLookupsWords))
}

// HandleLookups handles GET /thesaurus/lookups?word=<w1>&word=<w2>..., the
// same lookup as /thesaurus/lookup for many words in one request. Any
// database error fails the whole batch, so a caller never mistakes a partial
// answer for a complete one.
func (h *Handler) HandleLookups(w http.ResponseWriter, r *http.Request) {
	words := lookupsWords(r)
	if len(words) == 0 || len(words) > MaxLookupsWords {
		http.Error(w, fmt.Sprintf(`{"error": "give 1 to %d 'word' parameters"}`, MaxLookupsWords), http.StatusBadRequest)
		return
	}

	start := time.Now()
	resp := LookupsResponse{Results: []*thesaurus.LookupResult{}, Missing: []string{}}
	for _, word := range words {
		if err := r.Context().Err(); err != nil {
			slog.Info("lookups: caller gone, batch abandoned", "words", len(words), "done", len(resp.Results)+len(resp.Missing), "err", err)
			return
		}
		result, err := thesaurus.GetLookup(h.database, word)
		if errors.Is(err, thesaurus.ErrWordNotFound) {
			resp.Missing = append(resp.Missing, word)
			continue
		}
		if err != nil {
			slog.Error("lookups failed", "word", word, "words", len(words), "err", err)
			http.Error(w, `{"error": "lookup failed"}`, http.StatusInternalServerError)
			return
		}
		resp.Results = append(resp.Results, result)
	}
	slog.Debug("lookups served", "words", len(words), "found", len(resp.Results), "missing", len(resp.Missing), "ms", time.Since(start).Milliseconds())

	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(resp); err != nil {
		slog.Error("failed to encode lookups response", "words", len(words), "err", err)
	}
}
