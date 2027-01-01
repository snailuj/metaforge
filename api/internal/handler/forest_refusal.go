package handler

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"

	"github.com/snailuj/metaforge/internal/forestcache"
)

const (
	// reasonNotStored: the word has no stored forest at the requested depth.
	reasonNotStored = "not_stored"
	// reasonNoNewForests: it has one, but a new one was asked for.
	reasonNoNewForests = "no_new_forests"
	// forestSuggestions is how many other words a refusal offers.
	forestSuggestions = 4
)

// noNewForest is the body of a refusal when a cache is configured: it says why,
// and what the reader can open instead.
type noNewForest struct {
	Error      string                   `json:"error"`
	Reason     string                   `json:"reason"`
	StoredHops []int                    `json:"stored_hops"`
	Try        []forestcache.Suggestion `json:"try"`
}

// refuseNoNewForest answers a request that only a new forest could serve when
// none can be made. Without a cache, or when the cache cannot describe the
// word, the body is the bare {"error": msg}: a failed lookup must neither hide
// the refusal nor claim anything about what is stored.
func (h *ForestHandler) refuseNoNewForest(w http.ResponseWriter, r *http.Request, word string, maxHops, status int, msg string) {
	if h.Cache == nil {
		writeForestError(w, status, msg)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	body, err := h.describeStored(r.Context(), word, maxHops)
	if err != nil {
		slog.Warn("forest: cannot say what is stored, refusing without suggestions", "word", word, "max_hops", maxHops, "status", status, "err", err)
		writeForestError(w, status, msg)
		return
	}
	body.Error = msg
	slog.Info("forest: refused, no new forest can be made", "word", word, "max_hops", maxHops, "status", status,
		"reason", body.Reason, "stored_hops", body.StoredHops, "suggestions", len(body.Try))
	writeForestJSON(w, status, body)
}

// describeStored reads what the cache holds for word and what else it offers.
func (h *ForestHandler) describeStored(ctx context.Context, word string, maxHops int) (noNewForest, error) {
	// Read the pool again even after a miss, so a pool that cannot be read is
	// never reported as not stored.
	_, stored, err := h.Cache.Random(ctx, word, maxHops)
	if err != nil {
		return noNewForest{}, fmt.Errorf("read pool: %w", err)
	}
	hops, err := h.Cache.StoredHops(ctx, word)
	if err != nil {
		return noNewForest{}, fmt.Errorf("read stored depths: %w", err)
	}
	try, err := h.Cache.Sample(ctx, word, maxHops, forestSuggestions)
	if err != nil {
		return noNewForest{}, fmt.Errorf("sample suggestions: %w", err)
	}
	reason := reasonNotStored
	if stored {
		reason = reasonNoNewForests
	}
	return noNewForest{Reason: reason, StoredHops: hops, Try: try}, nil
}
