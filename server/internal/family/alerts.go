package family

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/darktama/parentalcontrol/server/internal/chat"
	"github.com/darktama/parentalcontrol/server/internal/tunnel"
)

// Penting and Mendesak (see chat/alerts.go) reach the child's PC over the tunnel.
//
//	VPS → PC: chat.alert         a message that should pop up now
//	PC → VPS: chat.alert.update  what happened to it: shown | not_on_pc | answered{text} | expired
//	PC → VPS: chat.alert.post    the Telegram mirror: a Penting the PC already handled

// AlertArgs is the argument of chat.alert (VPS → PC).
type AlertArgs struct {
	MsgID     int64    `json:"msgId"`
	ChildSid  string   `json:"childSid"`
	Level     string   `json:"level"` // important | urgent
	Text      string   `json:"text"`
	Options   []string `json:"options,omitempty"`
	AdminName string   `json:"adminName"`
	CreatedAt int64    `json:"createdAt"`
}

// AlertUpdateArgs is the argument of chat.alert.update (PC → VPS).
type AlertUpdateArgs struct {
	MsgID  int64  `json:"msgId"`
	Status string `json:"status"`
	Text   string `json:"text,omitempty"`
}

// AlertPostArgs is the argument of chat.alert.post (PC → VPS).
type AlertPostArgs struct {
	ChildSid string `json:"childSid"`
	Text     string `json:"text"`
	Level    string `json:"level"`  // important
	Status   string `json:"status"` // shown | not_on_pc
}

func (f *familyService) registerAlerts() {
	tunnel.RegisterOp("chat.alert.update", f.handleAlertUpdateOp)
	tunnel.RegisterOp("chat.alert.post", f.handleAlertPostOp)
	tunnel.RegisterOp("chat.alert.presets", f.handleAlertPresetsOp)
	env := f.core.Env()
	env.OnMessage = append(env.OnMessage, f.onAlertMessage)
	chainHello(func(_ context.Context, _ string, _ func(any) error) { go f.redeliverAlerts() })
	go f.alertSweeper()
}

// alertSweeper moves Mendesak that waited out their hour to "expired".
func (f *familyService) alertSweeper() {
	for range time.Tick(30 * time.Second) {
		f.core.ExpireAlerts(context.Background())
	}
}

// alertTargets returns the sids of the children who read m as participants.
func (f *familyService) alertTargets(m chat.Message) []string {
	rows, err := f.d.DB.Query(`SELECT p.ref FROM chat_member m JOIN chat_person p ON p.id=m.person_id
		WHERE m.conv_id=? AND m.mode='participant' AND m.person_id<>? AND p.role=? AND p.ref IS NOT NULL AND p.disabled_at IS NULL`,
		m.ConvID, m.SenderID, RoleChild)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var sid string
		if rows.Scan(&sid) == nil && sid != "" {
			out = append(out, sid)
		}
	}
	return out
}

// onAlertMessage sends a fresh Penting or Mendesak to the PC.
func (f *familyService) onAlertMessage(m chat.Message) {
	a, ok := chat.ParseAlert(m.Payload)
	if !ok || m.DeletedAt != 0 || a.Status != chat.AlertSent {
		return
	}
	go f.dispatchAlert(m, a)
}

func (f *familyService) dispatchAlert(m chat.Message, a chat.Alert) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	sids := f.alertTargets(m)
	if len(sids) == 0 {
		return // nobody on a PC reads this conversation
	}
	delivered := false
	for _, sid := range sids {
		if f.sendAlert(ctx, m, a, sid) == nil {
			delivered = true
		}
	}
	if !delivered {
		// The PC is off: Penting is not held, Mendesak is sent again when the PC is back (within the hour).
		f.core.UpdateAlert(ctx, m.ID, chat.AlertAway, "", 0)
	}
}

func (f *familyService) sendAlert(ctx context.Context, m chat.Message, a chat.Alert, sid string) error {
	if f.d.Tunnel == nil || !f.d.Tunnel.Online() {
		return tunnel.ErrOffline
	}
	return f.d.Tunnel.Notify(ctx, "chat.alert", AlertArgs{MsgID: m.ID, ChildSid: sid, Level: a.Level, Text: m.Body, Options: a.Options,
		AdminName: AdminName(f.d.DB), CreatedAt: m.CreatedAt})
}

// redeliverAlerts runs when the PC's tunnel connects: Mendesak younger than an
// hour that the PC has not shown yet go out again. The PC knows the message id
// and answers an alert it already has with its current state.
func (f *familyService) redeliverAlerts() {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	f.core.ExpireAlerts(ctx)
	list, err := f.core.PendingAlerts(ctx)
	if err != nil {
		return
	}
	for _, m := range list {
		a, ok := chat.ParseAlert(m.Payload)
		if !ok {
			continue
		}
		for _, sid := range f.alertTargets(m) {
			_ = f.sendAlert(ctx, m, a, sid)
		}
	}
}

func (f *familyService) handleAlertUpdateOp(ctx context.Context, _ string, raw json.RawMessage) (any, error) {
	var a AlertUpdateArgs
	if json.Unmarshal(raw, &a) != nil || a.MsgID <= 0 {
		return nil, errors.New("bad_args")
	}
	if a.Status == "not_on_pc" {
		a.Status = chat.AlertAway // the wire word; the chat core keeps its own
	}
	switch a.Status {
	case chat.AlertShown, chat.AlertAway, chat.AlertExpired:
	case chat.AlertAnswered:
		if strings.TrimSpace(a.Text) == "" {
			return nil, errors.New("bad_args")
		}
	default:
		return nil, errors.New("bad_args")
	}
	m, err := f.core.Message(ctx, a.MsgID)
	if err != nil {
		return nil, errors.New("not_found")
	}
	var child int64
	if a.Status == chat.AlertAnswered {
		child = f.alertChild(m)
		if child == 0 {
			return nil, errors.New("not_found")
		}
	}
	if _, _, err := f.core.UpdateAlert(ctx, a.MsgID, a.Status, a.Text, child); err != nil {
		if errors.Is(err, chat.ErrAlertGone) {
			return nil, errors.New("not_found")
		}
		return nil, errors.New("failed")
	}
	return map[string]any{"ok": true}, nil
}

// alertChild is the child who answers an alert in m's conversation.
func (f *familyService) alertChild(m chat.Message) int64 {
	var id int64
	_ = f.d.DB.QueryRow(`SELECT p.id FROM chat_member m JOIN chat_person p ON p.id=m.person_id
		WHERE m.conv_id=? AND m.mode='participant' AND p.role=? AND p.disabled_at IS NULL ORDER BY p.id LIMIT 1`, m.ConvID, RoleChild).Scan(&id)
	return id
}

// handleAlertPostOp writes the chat copy of a message the admin sent from
// Telegram: an admin message at level Penting, already shown or skipped.
func (f *familyService) handleAlertPostOp(ctx context.Context, _ string, raw json.RawMessage) (any, error) {
	var a AlertPostArgs
	bad := json.Unmarshal(raw, &a) != nil
	if a.Status == "not_on_pc" {
		a.Status = chat.AlertAway // the wire word; the chat core keeps its own
	}
	if bad || a.ChildSid == "" || strings.TrimSpace(a.Text) == "" || a.Level != chat.LevelImportant ||
		(a.Status != chat.AlertShown && a.Status != chat.AlertAway) {
		return nil, errors.New("bad_args")
	}
	if !ChatEnabled(f.d.DB) {
		return nil, errors.New("chat_off")
	}
	childID, _, err := f.childPersonBySid(ctx, a.ChildSid)
	if err != nil {
		return nil, errors.New("not_found")
	}
	conv, err := f.childDirectConv(ctx, childID)
	if err != nil {
		return nil, errors.New("failed")
	}
	if _, err := f.core.PostAlert(ctx, conv, f.adminPersonID(ctx), cleanLine(a.Text, 2000), a.Level, a.Status); err != nil {
		return nil, errors.New("failed")
	}
	return map[string]any{"ok": true}, nil
}

// chat.alert.presets (PC → VPS) sends the answer options the PC offers by
// default, so the admin's composer can show them as the starting options of a
// Mendesak. The PC sends them at every connect and after a change.
const kvAlertPresets = "alert_presets"

// AlertPresetsArgs is the argument of chat.alert.presets.
type AlertPresetsArgs struct {
	Presets []string `json:"presets"`
}

// cleanPresets keeps the usable options (valid ones, at most the limit).
func cleanPresets(in []string) []string {
	out := []string{}
	for _, p := range in {
		if c, err := chat.CleanAlertOptions([]string{p}); err == nil {
			out = append(out, c[0])
		}
		if len(out) == chat.AlertMaxOptions {
			break
		}
	}
	return out
}

func (f *familyService) handleAlertPresetsOp(ctx context.Context, _ string, raw json.RawMessage) (any, error) {
	var a AlertPresetsArgs
	if json.Unmarshal(raw, &a) != nil {
		return nil, errors.New("bad_args")
	}
	b, _ := json.Marshal(cleanPresets(a.Presets))
	if _, err := f.d.DB.ExecContext(ctx, `INSERT INTO server_kv(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`, kvAlertPresets, string(b)); err != nil {
		return nil, errors.New("failed")
	}
	return map[string]any{"ok": true}, nil
}

// alertPresets are the options the PC last reported (empty before it did).
func alertPresets(db interface {
	QueryRow(query string, args ...any) *sql.Row
}) []string {
	var v string
	out := []string{}
	if db.QueryRow(`SELECT v FROM server_kv WHERE k=?`, kvAlertPresets).Scan(&v) == nil {
		_ = json.Unmarshal([]byte(v), &out)
	}
	return out
}
