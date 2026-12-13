package family

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/darktama/parentalcontrol/server/internal/app"
	"github.com/darktama/parentalcontrol/server/internal/auth"
	"github.com/darktama/parentalcontrol/server/internal/devices"
	"github.com/darktama/parentalcontrol/server/internal/ratelimit"
	"github.com/darktama/parentalcontrol/server/internal/store"
	"github.com/darktama/parentalcontrol/server/internal/tunnel"
)

const (
	pcSessionTokenTTL  = 60 * time.Second
	pcSessionCookieTTL = 12 * time.Hour

	pcSessPrefix     = "pcsess:"
	pcSessOpenPrefix = "pcsess_open:"
)

type pcSessionTokenRecord struct {
	PCID      string `json:"pcId"`
	ChildSid  string `json:"childSid"`
	ChildName string `json:"childName"`
	To        string `json:"to"`
	Conv      int64  `json:"conv,omitempty"`
	ExpiresAt int64  `json:"expiresAt"`
}

type pcSessionService struct {
	d         app.Deps
	redeemLim *ratelimit.Limiter
}

func registerPCSession(mux *http.ServeMux, d app.Deps) {
	ps := &pcSessionService{
		d:         d,
		redeemLim: ratelimit.New(10.0/600.0, 10),
	}
	tunnel.RegisterOp("fam.session.create", ps.rpcSessionCreate)
	mux.HandleFunc("POST /api/vps/pcsession/redeem", ps.handleRedeem)
}

func (ps *pcSessionService) rpcSessionCreate(ctx context.Context, pcID string, raw json.RawMessage) (any, error) {
	var a SessionCreateArgs
	if err := json.Unmarshal(raw, &a); err != nil || strings.TrimSpace(a.ChildSid) == "" {
		return nil, errors.New("bad_args")
	}
	to := a.To
	if to == "" {
		to = "chat"
	}
	if to != "chat" && to != "ask" {
		return nil, errors.New("bad_args")
	}

	var conv int64
	if to == "chat" && a.Conv > 0 {
		conv = a.Conv
	}
	now := nowOf(ps.d).Unix()
	exp := now + int64(pcSessionTokenTTL/time.Second)
	tok := store.Token(20)
	hash := store.Hash(tok)
	rec := pcSessionTokenRecord{
		PCID:      pcID,
		ChildSid:  a.ChildSid,
		ChildName: strings.TrimSpace(a.ChildName),
		To:        to,
		Conv:      conv,
		ExpiresAt: exp,
	}
	val, _ := json.Marshal(rec)
	openKey := pcSessOpenPrefix + pcID + ":" + a.ChildSid

	tx, err := ps.d.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	var prevHash string
	if err := tx.QueryRowContext(ctx, `SELECT v FROM server_kv WHERE k=?`, openKey).Scan(&prevHash); err == nil && prevHash != "" {
		_, _ = tx.ExecContext(ctx, `DELETE FROM server_kv WHERE k=?`, pcSessPrefix+prevHash)
	}
	if _, err := tx.ExecContext(ctx, `INSERT OR REPLACE INTO server_kv(k, v) VALUES(?, ?)`, pcSessPrefix+hash, string(val)); err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT OR REPLACE INTO server_kv(k, v) VALUES(?, ?)`, openKey, hash); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}

	return SessionCreateReply{
		URL:       strings.TrimRight(ps.d.Cfg.Origin, "/") + "/pc#" + tok,
		ExpiresAt: exp,
	}, nil
}

func (ps *pcSessionService) handleRedeem(w http.ResponseWriter, r *http.Request) {
	if !auth.CheckOrigin(ps.d.Cfg, r) {
		failJSON(w, http.StatusForbidden, "origin")
		return
	}
	ip := clientIP(ps.d, r)
	if ok, wait := ps.redeemLim.Allow(ip); !ok {
		w.Header().Set("Retry-After", strconv.Itoa(int(wait.Seconds())+1))
		failJSON(w, http.StatusTooManyRequests, "rate_limited")
		return
	}
	var req struct {
		Token string `json:"token"`
	}
	if !decodeJSON(w, r, &req) || strings.TrimSpace(req.Token) == "" {
		failJSON(w, http.StatusBadRequest, "session_invalid")
		return
	}
	if devices.Default == nil {
		failJSON(w, http.StatusInternalServerError, "server")
		return
	}

	hash := store.Hash(strings.TrimSpace(req.Token))
	now := nowOf(ps.d).Unix()
	ctx := r.Context()

	tx, err := ps.d.DB.BeginTx(ctx, nil)
	if err != nil {
		failJSON(w, http.StatusInternalServerError, "server")
		return
	}
	defer tx.Rollback()

	var rawVal string
	err = tx.QueryRowContext(ctx, `SELECT v FROM server_kv WHERE k=?`, pcSessPrefix+hash).Scan(&rawVal)
	if errors.Is(err, sql.ErrNoRows) {
		failJSON(w, http.StatusBadRequest, "session_invalid")
		return
	}
	if err != nil {
		failJSON(w, http.StatusInternalServerError, "server")
		return
	}
	// Single-use: remove immediately inside the transaction.
	if _, err := tx.ExecContext(ctx, `DELETE FROM server_kv WHERE k=?`, pcSessPrefix+hash); err != nil {
		failJSON(w, http.StatusInternalServerError, "server")
		return
	}
	var rec pcSessionTokenRecord
	if json.Unmarshal([]byte(rawVal), &rec) != nil {
		_ = tx.Commit()
		failJSON(w, http.StatusBadRequest, "session_invalid")
		return
	}
	_, _ = tx.ExecContext(ctx, `DELETE FROM server_kv WHERE k=? AND v=?`, pcSessOpenPrefix+rec.PCID+":"+rec.ChildSid, hash)
	if now >= rec.ExpiresAt {
		_ = tx.Commit()
		failJSON(w, http.StatusBadRequest, "session_invalid")
		return
	}

	var personID sql.NullInt64
	_ = tx.QueryRowContext(ctx, `SELECT id FROM chat_person WHERE role=? AND ref=? AND disabled_at IS NULL`, RoleChild, rec.ChildSid).Scan(&personID)
	var personVal any
	if personID.Valid {
		personVal = personID.Int64
	}
	key := store.Token(32)
	exp := now + int64(pcSessionCookieTTL/time.Second)
	name := formatPCDeviceName(rec.ChildName)

	// One PC session per (pc, child): a request that still carries the cookie of
	// the active PC session of this very child continues it (same device, so its
	// push subscriptions survive). Anything else starts a new one and ends the rest.
	var devID string
	if c, cerr := r.Cookie(devices.CookieName); cerr == nil && c.Value != "" {
		var id string
		var until sql.NullInt64
		qerr := tx.QueryRowContext(ctx, `SELECT device_id, expires_at FROM devices
			WHERE key_hash=? AND kind=? AND status=? AND pc_id=? AND child_sid=?`,
			store.Hash(c.Value), KindPC, devices.StatusActive, rec.PCID, rec.ChildSid).Scan(&id, &until)
		if qerr == nil && (!until.Valid || until.Int64 > now) {
			if _, err := tx.ExecContext(ctx, `UPDATE devices SET key_hash=?, name=?, expires_at=?, last_seen_at=?, person_id=COALESCE(person_id, ?)
				WHERE device_id=? AND status=?`, store.Hash(key), name, exp, now, personVal, id, devices.StatusActive); err != nil {
				failJSON(w, http.StatusInternalServerError, "server")
				return
			}
			devID = id
		}
	}
	var gone []string
	if devID == "" {
		devID = store.Token(12)
		rows, err := tx.QueryContext(ctx, `SELECT device_id FROM devices WHERE pc_id=? AND child_sid=? AND kind=? AND status=?`,
			rec.PCID, rec.ChildSid, KindPC, devices.StatusActive)
		if err != nil {
			failJSON(w, http.StatusInternalServerError, "server")
			return
		}
		for rows.Next() {
			var id string
			if rows.Scan(&id) == nil {
				gone = append(gone, id)
			}
		}
		rows.Close()
		if _, err := tx.ExecContext(ctx, `UPDATE devices SET status='revoked', revoked_at=? WHERE pc_id=? AND child_sid=? AND kind=? AND status=?`,
			now, rec.PCID, rec.ChildSid, KindPC, devices.StatusActive); err != nil {
			failJSON(w, http.StatusInternalServerError, "server")
			return
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO devices(device_id, pc_id, child_sid, key_hash, name, status, created_at, last_seen_at, kind, expires_at, person_id)
			VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
			devID, rec.PCID, rec.ChildSid, store.Hash(key), name, devices.StatusActive, now, now, KindPC, exp, personVal); err != nil {
			failJSON(w, http.StatusInternalServerError, "server")
			return
		}
	}
	if err := tx.Commit(); err != nil {
		failJSON(w, http.StatusInternalServerError, "server")
		return
	}
	// Ended sessions lose their push rows. Silent: no device.revoked goes to the
	// PC, because this is the PC's own session housekeeping, not a phone leaving.
	for _, id := range gone {
		devices.Default.CredentialGone(id)
	}

	_, _ = ps.d.DB.Exec(`INSERT INTO audit(at, actor, action, detail) VALUES(?,?,?,?)`, now, "pcsession", "device.pc_session", devID)
	devices.Default.SetDeviceCookie(w, key, pcSessionCookieTTL)
	target := "/chat"
	if rec.To == "ask" {
		target = "/chat#/ask"
	} else if rec.Conv > 0 {
		target = "/chat#/c/" + strconv.FormatInt(rec.Conv, 10)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"redirect": target,
	})
}

func formatPCDeviceName(childName string) string {
	var b strings.Builder
	for _, r := range strings.TrimSpace(childName) {
		if r < 0x20 || r == 0x7f {
			continue
		}
		b.WriteRune(r)
	}
	clean := b.String()
	if clean == "" {
		return "PC"
	}
	out := "PC · " + clean
	for utf8.RuneCountInString(out) > 40 {
		_, sz := utf8.DecodeLastRuneInString(out)
		out = out[:len(out)-sz]
	}
	return out
}

func clientIP(d app.Deps, r *http.Request) string {
	if d.Cfg.TLSMode == "proxy" {
		if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
			parts := strings.Split(xff, ",")
			return strings.TrimSpace(parts[len(parts)-1])
		}
	}
	h, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return h
}
