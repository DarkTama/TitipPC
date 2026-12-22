package chat

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// Manual clear ("Hapus sekarang"): the admin removes messages and photos, or
// photos only, in one conversation or all, older than a range or everything.
// It reuses the retention deletion (purgeMessages / purgePhotos).

// ClearRequest says what to clear.
type ClearRequest struct {
	What  string `json:"what"`  // "all" (messages and photos) or "photos"
	Conv  int64  `json:"conv"`  // 0: every conversation
	Range string `json:"range"` // "all", "1w", "1m" or "3m"
}

// ClearCounts is the preview and the result of a clear: counts and bytes only.
type ClearCounts struct {
	Messages int64 `json:"messages"`
	Images   int64 `json:"images"`
	Bytes    int64 `json:"bytes"`
}

func (r ClearRequest) valid() bool {
	if r.What != "all" && r.What != "photos" || r.Conv < 0 {
		return false
	}
	switch r.Range {
	case "all", "1w", "1m", "3m":
		return true
	}
	return false
}

// scope turns the request into the shared deletion scope and the frame cutoff
// (0 for everything).
func (r ClearRequest) scope(now time.Time) (purgeScope, int64) {
	var cut int64
	switch r.Range {
	case "1w":
		cut = now.AddDate(0, 0, -7).Unix()
	case "1m":
		cut = now.AddDate(0, -1, 0).Unix()
	case "3m":
		cut = now.AddDate(0, -3, 0).Unix()
	}
	before := cut
	if cut == 0 {
		before = math.MaxInt64
	}
	return purgeScope{conv: r.Conv, before: before}, cut
}

var errBadClear = errors.New("chat: bad clear request")

// PreviewClear counts what ClearNow would delete, without changing anything.
func (c *Core) PreviewClear(ctx context.Context, now time.Time, req ClearRequest) (ClearCounts, error) {
	if !req.valid() {
		return ClearCounts{}, errBadClear
	}
	sc, _ := req.scope(now)
	msgs, imgs, bytes, err := c.countScope(ctx, sc, req.What == "photos")
	return ClearCounts{Messages: msgs, Images: imgs, Bytes: bytes}, err
}

// ClearNow runs the clear, tells open clients, and writes one audit row with
// counts only.
func (c *Core) ClearNow(ctx context.Context, now time.Time, req ClearRequest) (ClearCounts, error) {
	if !req.valid() {
		return ClearCounts{}, errBadClear
	}
	rs := c.retState()
	rs.mu.Lock() // never beside the nightly run
	defer rs.mu.Unlock()

	sc, cut := req.scope(now)
	var res Result
	var err error
	if req.What == "photos" {
		err = c.purgePhotos(ctx, sc, &res)
	} else {
		err = c.purgeMessages(ctx, sc, &res)
	}
	out := ClearCounts{Messages: res.MessagesDeleted, Images: res.ImagesDeleted + res.PhotosDeleted, Bytes: res.BytesFreed}
	if out.Messages > 0 || out.Images > 0 {
		c.broadcastPurge(ctx, req, cut)
	}
	detail := fmt.Sprintf("what=%s conv=%d range=%s msgs=%d imgs=%d bytes=%d", req.What, req.Conv, req.Range, out.Messages, out.Images, out.Bytes)
	_, _ = c.env.DB.ExecContext(context.WithoutCancel(ctx), `INSERT INTO audit(at, actor, action, detail) VALUES(?,?,?,?)`,
		now.Unix(), "admin", "chat.clear", detail)
	if err == nil {
		for _, hook := range c.env.OnClear {
			hook(req, out, now)
		}
	}
	if c.env.Log != nil {
		c.env.Log.Info("chat manual clear", "what", req.What, "conv", req.Conv, "range", req.Range,
			"msgs", out.Messages, "imgs", out.Images, "bytes", out.Bytes)
	}
	return out, err
}

// broadcastPurge sends one "purge" frame per affected conversation so open
// clients drop the messages or show "photo deleted" without a reload.
func (c *Core) broadcastPurge(ctx context.Context, req ClearRequest, cut int64) {
	h := c.Hub()
	if h == nil {
		return
	}
	ids := []int64{req.Conv}
	if req.Conv == 0 {
		ids = ids[:0]
		rows, err := c.env.DB.QueryContext(ctx, `SELECT id FROM chat_conv`)
		if err != nil {
			return
		}
		for rows.Next() {
			var id int64
			if rows.Scan(&id) == nil {
				ids = append(ids, id)
			}
		}
		rows.Close()
	}
	for _, id := range ids {
		h.Broadcast(id, purgeFrame{T: framePurge, Conv: id, What: req.What, Before: cut})
	}
}

func clearRequestFromQuery(r *http.Request) ClearRequest {
	q := r.URL.Query()
	conv, _ := strconv.ParseInt(strings.TrimSpace(q.Get("conv")), 10, 64)
	return ClearRequest{What: q.Get("what"), Conv: conv, Range: q.Get("range")}
}

func (c *Core) handleAdminClearPreview(w http.ResponseWriter, r *http.Request) {
	if _, ok := c.requireAdmin(w, r); !ok {
		return
	}
	req := clearRequestFromQuery(r)
	if !req.valid() {
		fail(w, http.StatusBadRequest, "bad_clear")
		return
	}
	counts, err := c.PreviewClear(r.Context(), c.env.Now(), req)
	if err != nil {
		fail(w, http.StatusInternalServerError, "server")
		return
	}
	writeJSON(w, http.StatusOK, counts)
}

func (c *Core) handleAdminClear(w http.ResponseWriter, r *http.Request) {
	if _, ok := c.requireAdmin(w, r); !ok {
		return
	}
	var req ClearRequest
	if !decode(w, r, &req) {
		return
	}
	if !req.valid() {
		fail(w, http.StatusBadRequest, "bad_clear")
		return
	}
	counts, err := c.ClearNow(r.Context(), c.env.Now(), req)
	if err != nil {
		fail(w, http.StatusInternalServerError, "server")
		return
	}
	writeJSON(w, http.StatusOK, counts)
}
