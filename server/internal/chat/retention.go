package chat

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	retentionBatchSize  = 500
	defaultRetentionMon = 3
	defaultRetentionAt  = "03:40"
	pushFailureLimit    = 5
	retentionKVKey      = "retention_months"
	photoKVKey          = "retention_photo"
)

// Result summarizes one retention run (counts and bytes only, never content).
type Result struct {
	MessagesDeleted int64 `json:"messagesDeleted"`
	ImagesDeleted   int64 `json:"imagesDeleted"`
	PhotosDeleted   int64 `json:"photosDeleted"` // photos removed while their message stayed
	OrphansDeleted  int64 `json:"orphansDeleted"`
	SweptFiles      int64 `json:"sweptFiles"`
	PushDeleted     int64 `json:"pushDeleted"`
	BytesFreed      int64 `json:"bytesFreed"`
}

// Preview is the dry-run count returned before changing retention_months.
type Preview struct {
	Months   int   `json:"months"`
	Messages int64 `json:"messages"`
	Images   int64 `json:"images"`
	Bytes    int64 `json:"bytes"`
}

type retentionState struct {
	mu       sync.Mutex
	timeMu   sync.RWMutex
	timeHHMM string
}

var retStates sync.Map // *Core -> *retentionState

func (c *Core) retState() *retentionState {
	if v, ok := retStates.Load(c); ok {
		return v.(*retentionState)
	}
	hhmm := c.env.Limits.RetentionTime
	if _, ok := parseHM(hhmm); !ok {
		hhmm = defaultRetentionAt
	}
	s := &retentionState{timeHHMM: hhmm}
	v, _ := retStates.LoadOrStore(c, s)
	return v.(*retentionState)
}

func (c *Core) location() *time.Location {
	if c.env.Location != nil {
		return c.env.Location
	}
	return time.Local
}

// AllowedRetentionMonths reports whether m is one of the permitted retention periods (1, 2, 3, 6, 12).
func AllowedRetentionMonths(m int) bool {
	switch m {
	case 1, 2, 3, 6, 12:
		return true
	}
	return false
}

// RetentionMonths returns the configured retention period in months (default 3).
func (c *Core) RetentionMonths(ctx context.Context) int {
	var raw string
	err := c.env.DB.QueryRowContext(ctx, `SELECT v FROM server_kv WHERE k=?`, retentionKVKey).Scan(&raw)
	if err == nil {
		if m, err := strconv.Atoi(strings.TrimSpace(raw)); err == nil && AllowedRetentionMonths(m) {
			return m
		}
	}
	if AllowedRetentionMonths(c.env.Limits.RetentionMonths) {
		return c.env.Limits.RetentionMonths
	}
	return defaultRetentionMon
}

// SetRetentionMonths validates and persists retention_months in server_kv.
func (c *Core) SetRetentionMonths(ctx context.Context, months int) error {
	if !AllowedRetentionMonths(months) {
		return errors.New("chat: invalid retention months")
	}
	_, err := c.env.DB.ExecContext(ctx, `INSERT INTO server_kv(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`,
		retentionKVKey, strconv.Itoa(months))
	return err
}

// Photo retention: how long photos stay when messages stay longer. "same" (the
// default) keeps photos as long as messages.
const photoSame = "same"

var photoDays = map[string]int{"1w": 7, "2w": 14, "1m": 30, "3m": 90}

// AllowedPhotoRetention reports whether v is one of "same", "1w", "2w", "1m", "3m".
func AllowedPhotoRetention(v string) bool {
	if v == photoSame {
		return true
	}
	_, ok := photoDays[v]
	return ok
}

// ClampPhotoRetention makes a photo setting never longer than message retention:
// a longer one becomes "same" (which is exactly as long as messages).
func ClampPhotoRetention(v string, messageMonths int) string {
	d, ok := photoDays[v]
	if !ok || d > messageMonths*30 {
		return photoSame
	}
	return v
}

// PhotoRetention returns the stored photo setting, clamped to message months.
func (c *Core) PhotoRetention(ctx context.Context) string {
	return c.photoRetentionFor(ctx, c.RetentionMonths(ctx))
}

func (c *Core) photoRetentionFor(ctx context.Context, messageMonths int) string {
	var raw string
	if err := c.env.DB.QueryRowContext(ctx, `SELECT v FROM server_kv WHERE k=?`, photoKVKey).Scan(&raw); err != nil {
		return photoSame
	}
	return ClampPhotoRetention(strings.TrimSpace(raw), messageMonths)
}

// SetPhotoRetention validates and persists the photo setting; a value longer
// than the message retention months is stored as "same".
func (c *Core) SetPhotoRetention(ctx context.Context, v string, messageMonths int) error {
	if !AllowedPhotoRetention(v) {
		return errors.New("chat: invalid photo retention")
	}
	_, err := c.env.DB.ExecContext(ctx, `INSERT INTO server_kv(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`,
		photoKVKey, ClampPhotoRetention(v, messageMonths))
	return err
}

// photoCutoff is the unix time before which photos go; 0 when photos follow messages.
func photoCutoff(now time.Time, v string) int64 {
	switch v {
	case "1w":
		return now.AddDate(0, 0, -7).Unix()
	case "2w":
		return now.AddDate(0, 0, -14).Unix()
	case "1m":
		return now.AddDate(0, -1, 0).Unix()
	case "3m":
		return now.AddDate(0, -3, 0).Unix()
	}
	return 0
}

func retentionCutoff(now time.Time, months int) time.Time {
	return now.AddDate(0, -months, 0)
}

// ParseRetentionTime parses PCS_RETENTION_TIME ("HH:MM", default "03:40").
func ParseRetentionTime(getenv func(string) string) (string, error) {
	if getenv == nil {
		return defaultRetentionAt, nil
	}
	v := strings.TrimSpace(getenv("PCS_RETENTION_TIME"))
	if v == "" {
		return defaultRetentionAt, nil
	}
	if _, ok := parseHM(v); !ok {
		return "", fmt.Errorf("PCS_RETENTION_TIME %q must be HH:MM (00:00-23:59)", v)
	}
	return v, nil
}

// nextRetentionRun returns the next HH:MM strictly after now in loc.
func nextRetentionRun(now time.Time, hhmm string, loc *time.Location) time.Time {
	if loc == nil {
		loc = time.Local
	}
	mins, ok := parseHM(hhmm)
	if !ok {
		mins, _ = parseHM(defaultRetentionAt)
	}
	local := now.In(loc)
	next := time.Date(local.Year(), local.Month(), local.Day(), mins/60, mins%60, 0, 0, loc)
	if !next.After(local) {
		next = next.AddDate(0, 0, 1)
	}
	return next
}

// NextRetentionRun returns the next scheduled retention time after now.
func (c *Core) NextRetentionRun(now time.Time) time.Time {
	rs := c.retState()
	rs.timeMu.RLock()
	hhmm := rs.timeHHMM
	rs.timeMu.RUnlock()
	return nextRetentionRun(now, hhmm, c.location())
}

// StartRetention starts the daily retention goroutine at PCS_RETENTION_TIME
// (default 03:40) in Env.Location and returns a stop function.
func StartRetention(c *Core, getenv func(string) string) (func(), error) {
	hhmm, err := ParseRetentionTime(getenv)
	if err != nil {
		return nil, err
	}
	if getenv == nil || strings.TrimSpace(getenv("PCS_RETENTION_TIME")) == "" {
		if _, ok := parseHM(c.env.Limits.RetentionTime); ok {
			hhmm = c.env.Limits.RetentionTime
		}
	}
	rs := c.retState()
	rs.timeMu.Lock()
	rs.timeHHMM = hhmm
	rs.timeMu.Unlock()

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		c.runRetentionLoop(ctx, hhmm, func(d time.Duration) (<-chan time.Time, func()) {
			t := time.NewTimer(d)
			return t.C, func() { t.Stop() }
		})
	}()
	return func() {
		cancel()
		<-done
	}, nil
}

func (c *Core) runRetentionLoop(ctx context.Context, hhmm string, after func(time.Duration) (<-chan time.Time, func())) {
	loc := c.location()
	for {
		now := c.env.Now()
		next := nextRetentionRun(now, hhmm, loc)
		wait := next.Sub(now)
		if wait < 0 {
			wait = 0
		}
		ch, stopTimer := after(wait)
		select {
		case <-ctx.Done():
			stopTimer()
			return
		case <-ch:
			stopTimer()
		}
		if ctx.Err() != nil {
			return
		}
		runNow := c.env.Now()
		if _, err := c.RunRetention(ctx, runNow); err != nil && !errors.Is(err, context.Canceled) && c.env.Log != nil {
			c.env.Log.Error("chat retention failed", "err", err)
		}
	}
}

// PreviewRetention counts messages and images that would be purged under months
// without modifying the database or disk.
func (c *Core) PreviewRetention(ctx context.Context, now time.Time, months int) (Preview, error) {
	if !AllowedRetentionMonths(months) {
		return Preview{}, errors.New("chat: invalid retention months")
	}
	cutoff := retentionCutoff(now, months).Unix()
	msgs, imgs, bytes, err := c.countScope(ctx, purgeScope{before: cutoff}, false)
	if err != nil {
		return Preview{}, err
	}
	return Preview{Months: months, Messages: msgs, Images: imgs, Bytes: bytes}, nil
}

// PhotoPreview counts the photos a photo retention of v would remove (their messages stay).
type PhotoPreview struct {
	Photo  string `json:"photo"`
	Images int64  `json:"images"`
	Bytes  int64  `json:"bytes"`
}

// PreviewPhotoRetention counts the photos a photo retention of v (clamped to
// months) would remove, without changing anything.
func (c *Core) PreviewPhotoRetention(ctx context.Context, now time.Time, months int, v string) (PhotoPreview, error) {
	if !AllowedPhotoRetention(v) {
		return PhotoPreview{}, errors.New("chat: invalid photo retention")
	}
	v = ClampPhotoRetention(v, months)
	out := PhotoPreview{Photo: v}
	cutoff := photoCutoff(now, v)
	if cutoff == 0 {
		cutoff = retentionCutoff(now, months).Unix()
	}
	_, imgs, bytes, err := c.countScope(ctx, purgeScope{before: cutoff}, true)
	if err != nil {
		return out, err
	}
	out.Images, out.Bytes = imgs, bytes
	return out, nil
}

// purgeScope says which messages a deletion covers: those created before
// `before` (math.MaxInt64 for everything), in one conversation (0: all).
type purgeScope struct {
	conv   int64
	before int64
}

func (sc purgeScope) where() (string, []any) {
	return `m.created_at < ? AND (? = 0 OR m.conv_id = ?)`, []any{sc.before, sc.conv, sc.conv}
}

// countScope counts messages, photos and photo bytes in scope. photosOnly leaves
// the message count out of the preview of a photo-only run (it is reported as 0).
func (c *Core) countScope(ctx context.Context, sc purgeScope, photosOnly bool) (msgs, imgs, bytes int64, err error) {
	w, args := sc.where()
	if !photosOnly {
		if err = c.env.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM chat_msg m WHERE `+w, args...).Scan(&msgs); err != nil {
			return
		}
	}
	err = c.env.DB.QueryRowContext(ctx, `SELECT COUNT(*), COALESCE(SUM(i.bytes + i.thumb_bytes), 0) FROM chat_msg m JOIN chat_image i ON i.id = m.image_id WHERE `+w, args...).Scan(&imgs, &bytes)
	return
}

// RunRetention deletes expired messages and their images in batches of 500,
// removes photos that outlived the photo setting (their messages stay), removes
// orphan images and unreferenced disk files, drops failed push subscriptions,
// runs OnSweep hooks, checkpoints WAL, and records an audit row.
func (c *Core) RunRetention(ctx context.Context, now time.Time) (Result, error) {
	rs := c.retState()
	rs.mu.Lock()
	defer rs.mu.Unlock()

	var res Result
	months := c.RetentionMonths(ctx)
	cutoff := retentionCutoff(now, months).Unix()

	if err := c.purgeMessages(ctx, purgeScope{before: cutoff}, &res); err != nil {
		return res, err
	}
	if photoCut := photoCutoff(now, c.photoRetentionFor(ctx, months)); photoCut > 0 {
		if err := c.purgePhotos(ctx, purgeScope{before: photoCut}, &res); err != nil {
			return res, err
		}
	}

	if err := c.purgeOrphans(ctx, &res); err != nil {
		return res, err
	}
	if err := c.purgeDetachedImages(ctx, &res); err != nil {
		return res, err
	}
	if err := c.sweepImageDir(ctx, &res); err != nil {
		return res, err
	}
	if err := ctx.Err(); err != nil {
		return res, err
	}
	pushRes, err := c.env.DB.ExecContext(ctx, `DELETE FROM chat_push WHERE failures >= ?`, pushFailureLimit)
	if err != nil {
		return res, err
	}
	if n, err := pushRes.RowsAffected(); err == nil {
		res.PushDeleted = n
	}

	c.FireSweep(ctx, now)

	_, _ = c.env.DB.ExecContext(ctx, `PRAGMA wal_checkpoint(TRUNCATE)`)
	_, _ = c.env.DB.ExecContext(ctx, `PRAGMA incremental_vacuum`)

	detail := fmt.Sprintf("msgs=%d imgs=%d photos=%d orphans=%d swept=%d push=%d bytes=%d",
		res.MessagesDeleted, res.ImagesDeleted, res.PhotosDeleted, res.OrphansDeleted, res.SweptFiles, res.PushDeleted, res.BytesFreed)
	_, _ = c.env.DB.ExecContext(ctx, `INSERT INTO audit(at, actor, action, detail) VALUES(?,?,?,?)`,
		now.Unix(), "retention", "chat.retention", detail)

	if c.env.Log != nil {
		c.env.Log.Info("chat retention completed",
			"msgs", res.MessagesDeleted,
			"imgs", res.ImagesDeleted,
			"photos", res.PhotosDeleted,
			"orphans", res.OrphansDeleted,
			"swept", res.SweptFiles,
			"push", res.PushDeleted,
			"bytesFreed", res.BytesFreed,
		)
	}
	return res, nil
}

// purgeMessages deletes the messages of sc and their image files, 500 at a time.
// Retention and the manual clear both use it.
func (c *Core) purgeMessages(ctx context.Context, sc purgeScope, res *Result) error {
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		msgIDs, imgIDs, err := c.nextPurgeBatch(ctx, sc, retentionBatchSize)
		if err != nil {
			return err
		}
		if len(msgIDs) == 0 {
			return nil
		}
		if len(imgIDs) > 0 {
			res.BytesFreed += c.sumImageBytes(ctx, imgIDs)
			if err := c.DeleteImageFiles(imgIDs); err != nil {
				return err
			}
			res.ImagesDeleted += int64(len(imgIDs))
		}
		if err := c.deleteMsgRows(ctx, msgIDs); err != nil {
			return err
		}
		res.MessagesDeleted += int64(len(msgIDs))
		c.FirePurge(msgIDs)
	}
}

// purgePhotos deletes the image files and rows of the messages of sc and clears
// the message's image link. The messages stay; they show "photo deleted".
func (c *Core) purgePhotos(ctx context.Context, sc purgeScope, res *Result) error {
	w, args := sc.where()
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		rows, err := c.env.DB.QueryContext(ctx, `SELECT m.id, m.image_id FROM chat_msg m JOIN chat_image i ON i.id = m.image_id WHERE `+w+` ORDER BY m.id LIMIT ?`,
			append(append([]any{}, args...), retentionBatchSize)...)
		if err != nil {
			return err
		}
		var msgIDs []int64
		var imgIDs []string
		seen := map[string]bool{}
		for rows.Next() {
			var id int64
			var img string
			if err := rows.Scan(&id, &img); err != nil {
				rows.Close()
				return err
			}
			msgIDs = append(msgIDs, id)
			if !seen[img] {
				seen[img] = true
				imgIDs = append(imgIDs, img)
			}
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		if len(msgIDs) == 0 {
			return nil
		}
		res.BytesFreed += c.sumImageBytes(ctx, imgIDs)
		if err := c.DeleteImageFiles(imgIDs); err != nil {
			return err
		}
		ph, a2 := inClause(msgIDs)
		if _, err := c.env.DB.ExecContext(ctx, `UPDATE chat_msg SET image_id=NULL WHERE id IN (`+ph+`)`, a2...); err != nil {
			return err
		}
		res.PhotosDeleted += int64(len(imgIDs))
	}
}

func inClause(ids []int64) (string, []any) {
	ph := strings.Repeat("?,", len(ids))
	args := make([]any, len(ids))
	for i, id := range ids {
		args[i] = id
	}
	return ph[:len(ph)-1], args
}

func (c *Core) nextPurgeBatch(ctx context.Context, sc purgeScope, limit int) ([]int64, []string, error) {
	w, args := sc.where()
	rows, err := c.env.DB.QueryContext(ctx, `SELECT m.id, COALESCE(m.image_id, '') FROM chat_msg m WHERE `+w+` ORDER BY m.id LIMIT ?`, append(args, limit)...)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	var msgIDs []int64
	var imgIDs []string
	seenImg := map[string]bool{}
	for rows.Next() {
		var id int64
		var img string
		if err := rows.Scan(&id, &img); err != nil {
			return nil, nil, err
		}
		msgIDs = append(msgIDs, id)
		if img != "" && !seenImg[img] {
			seenImg[img] = true
			imgIDs = append(imgIDs, img)
		}
	}
	return msgIDs, imgIDs, rows.Err()
}

func (c *Core) sumImageBytes(ctx context.Context, ids []string) int64 {
	if len(ids) == 0 {
		return 0
	}
	placeholders := strings.Repeat("?,", len(ids))
	placeholders = placeholders[:len(placeholders)-1]
	args := make([]any, len(ids))
	for i, id := range ids {
		args[i] = id
	}
	var sum int64
	_ = c.env.DB.QueryRowContext(ctx, `SELECT COALESCE(SUM(bytes + thumb_bytes), 0) FROM chat_image WHERE id IN (`+placeholders+`)`, args...).Scan(&sum)
	return sum
}

func (c *Core) deleteMsgRows(ctx context.Context, ids []int64) error {
	if len(ids) == 0 {
		return nil
	}
	placeholders := strings.Repeat("?,", len(ids))
	placeholders = placeholders[:len(placeholders)-1]
	args := make([]any, len(ids))
	for i, id := range ids {
		args[i] = id
	}
	_, err := c.env.DB.ExecContext(ctx, `DELETE FROM chat_msg WHERE id IN (`+placeholders+`)`, args...)
	return err
}

func (c *Core) purgeOrphans(ctx context.Context, res *Result) error {
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		ids, err := c.OrphanImages(ctx, retentionBatchSize)
		if err != nil {
			return err
		}
		if len(ids) == 0 {
			return nil
		}
		res.BytesFreed += c.sumImageBytes(ctx, ids)
		if err := c.DeleteImageFiles(ids); err != nil {
			return err
		}
		res.OrphansDeleted += int64(len(ids))
	}
}

func (c *Core) purgeDetachedImages(ctx context.Context, res *Result) error {
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		rows, err := c.env.DB.QueryContext(ctx, `SELECT id FROM chat_image WHERE attached_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM chat_msg WHERE chat_msg.image_id = chat_image.id) LIMIT ?`, retentionBatchSize)
		if err != nil {
			return err
		}
		var ids []string
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return err
			}
			ids = append(ids, id)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		if len(ids) == 0 {
			return nil
		}
		res.BytesFreed += c.sumImageBytes(ctx, ids)
		if err := c.DeleteImageFiles(ids); err != nil {
			return err
		}
		res.ImagesDeleted += int64(len(ids))
	}
}

func (c *Core) sweepImageDir(ctx context.Context, res *Result) error {
	s := c.images()
	if _, err := os.Stat(s.root); os.IsNotExist(err) {
		return nil
	}
	rows, err := c.env.DB.QueryContext(ctx, `SELECT id, mime FROM chat_image`)
	if err != nil {
		return err
	}
	known := map[string]string{}
	for rows.Next() {
		var id, mime string
		if err := rows.Scan(&id, &mime); err != nil {
			rows.Close()
			return err
		}
		known[id] = imgExt(mime)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	orphanAge := c.env.Limits.OrphanImageAge
	if orphanAge <= 0 {
		orphanAge = time.Hour
	}
	return filepath.WalkDir(s.root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if ctxErr := ctx.Err(); ctxErr != nil {
			return ctxErr
		}
		if d.IsDir() {
			return nil
		}
		name := d.Name()
		if strings.HasPrefix(name, ".up-") {
			if info, err := d.Info(); err == nil && time.Since(info.ModTime()) > orphanAge {
				if os.Remove(p) == nil {
					res.SweptFiles++
					res.BytesFreed += info.Size()
				}
			}
			return nil
		}
		if isKnownImageFile(name, known) {
			return nil
		}
		var size int64
		if info, err := d.Info(); err == nil {
			size = info.Size()
		}
		if os.Remove(p) == nil {
			res.SweptFiles++
			res.BytesFreed += size
		}
		return nil
	})
}

func isKnownImageFile(name string, known map[string]string) bool {
	var id, ext string
	switch {
	case strings.HasSuffix(name, ".t.gif"):
		id, ext = strings.TrimSuffix(name, ".t.gif"), "gif"
	case strings.HasSuffix(name, ".gif"):
		id, ext = strings.TrimSuffix(name, ".gif"), "gif"
	case strings.HasSuffix(name, ".t.webp"):
		id, ext = strings.TrimSuffix(name, ".t.webp"), "webp"
	case strings.HasSuffix(name, ".t.jpg"):
		id, ext = strings.TrimSuffix(name, ".t.jpg"), "jpg"
	case strings.HasSuffix(name, ".webp"):
		id, ext = strings.TrimSuffix(name, ".webp"), "webp"
	case strings.HasSuffix(name, ".jpg"):
		id, ext = strings.TrimSuffix(name, ".jpg"), "jpg"
	default:
		return false
	}
	wantExt, ok := known[id]
	return ok && wantExt == ext
}
