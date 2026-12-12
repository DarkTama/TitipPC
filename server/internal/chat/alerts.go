package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"unicode/utf8"
)

// Message urgency ("level"). Biasa is the default and is never stored: a
// message without a level payload is a normal message. The level and the state
// of the alert live in the text message's payload (no new column: the payload
// already travels with the message to every client and the retention sweep
// already handles it):
//
//	{"level":"important|urgent","urgent":true,"options":["Oke"],
//	 "alert":{"status":"sent","answerId":12}}
const (
	LevelNormal    = "normal"
	LevelImportant = "important" // Penting
	LevelUrgent    = "urgent"    // Mendesak
)

// Alert statuses. sent: handed to the tunnel, the PC has not answered yet;
// shown: a popup is up (or about to be) on the child's PC; not_on_pc: the child
// is not at the PC (Mendesak keeps waiting); answered: the child answered a
// Mendesak; expired: a Mendesak never reached the PC inside AlertHoldFor.
const (
	AlertSent     = "sent"
	AlertShown    = "shown"
	AlertNotOnPC  = "not_on_pc"
	AlertAnswered = "answered"
	AlertExpired  = "expired"
)

// AlertHoldFor is how long a Mendesak waits for a child who is not at the PC.
const AlertHoldFor int64 = 3600

// Limits of the answer options of a Mendesak.
const (
	AlertMaxOptions    = 6
	AlertMaxOptionRune = 60
)

// AdminRole is the role allowed to send Penting and Mendesak.
const AdminRole = "admin"

// Alert is the decoded alert part of a payload.
type Alert struct {
	Level    string
	Options  []string
	Status   string
	AnswerID int64
}

type alertPayload struct {
	Level   string     `json:"level,omitempty"`
	Urgent  bool       `json:"urgent,omitempty"`
	Options []string   `json:"options,omitempty"`
	Alert   *alertBody `json:"alert,omitempty"`
}

type alertBody struct {
	Status   string `json:"status"`
	AnswerID int64  `json:"answerId,omitempty"`
}

// ParseAlert reads the alert of a stored payload. ok is false for a normal message.
func ParseAlert(payload json.RawMessage) (Alert, bool) {
	if len(payload) == 0 {
		return Alert{}, false
	}
	var p alertPayload
	if json.Unmarshal(payload, &p) != nil || (p.Level != LevelImportant && p.Level != LevelUrgent) {
		return Alert{}, false
	}
	a := Alert{Level: p.Level, Options: p.Options}
	if p.Alert != nil {
		a.Status, a.AnswerID = p.Alert.Status, p.Alert.AnswerID
	}
	return a, true
}

// ValidAlertLevel reports whether s is one of the three levels.
func ValidAlertLevel(s string) bool {
	return s == LevelNormal || s == LevelImportant || s == LevelUrgent
}

// CleanAlertOptions checks the answer options of a Mendesak: at most 6, each
// 1 to 60 characters, no '|' (the PC stores them joined with it).
func CleanAlertOptions(in []string) ([]string, error) {
	if len(in) > AlertMaxOptions {
		return nil, errors.New("too many options")
	}
	out := make([]string, 0, len(in))
	for _, o := range in {
		o = strings.TrimSpace(o)
		if o == "" || utf8.RuneCountInString(o) > AlertMaxOptionRune || strings.ContainsRune(o, '|') || !utf8.ValidString(o) {
			return nil, errors.New("bad option")
		}
		for _, r := range o {
			if r < 0x20 || r == 0x7f {
				return nil, errors.New("bad option")
			}
		}
		out = append(out, o)
	}
	return out, nil
}

// scrubAlertKeys removes the keys that give a message an alert from a payload a
// client sent, so only sendMessage's own checked result can set them. A client
// payload that is not an object is returned as it is.
func scrubAlertKeys(payload json.RawMessage) json.RawMessage {
	if len(payload) == 0 {
		return payload
	}
	var m map[string]json.RawMessage
	if json.Unmarshal(payload, &m) != nil {
		return payload
	}
	for _, k := range []string{"level", "urgent", "options", "alert"} {
		delete(m, k)
	}
	if len(m) == 0 {
		return nil
	}
	b, _ := json.Marshal(m)
	return b
}

// alertPayloadFor builds the stored payload of a Penting or Mendesak from what
// the client asked for. The error code is the REST error.
func alertPayloadFor(p Principal, req json.RawMessage) (json.RawMessage, string) {
	var in struct {
		Level   string   `json:"level"`
		Options []string `json:"options"`
	}
	if len(req) == 0 || json.Unmarshal(req, &in) != nil {
		return nil, ""
	}
	if in.Level == "" || in.Level == LevelNormal {
		if len(in.Options) > 0 {
			return nil, "bad_options"
		}
		return nil, ""
	}
	if !ValidAlertLevel(in.Level) {
		return nil, "bad_level"
	}
	if p.Role != AdminRole {
		return nil, "forbidden"
	}
	if in.Level == LevelImportant && len(in.Options) > 0 {
		return nil, "bad_options"
	}
	opts, err := CleanAlertOptions(in.Options)
	if err != nil {
		return nil, "bad_options"
	}
	b, _ := json.Marshal(alertPayload{Level: in.Level, Urgent: true, Options: opts, Alert: &alertBody{Status: AlertSent}})
	return b, ""
}

var alertMu sync.Mutex

// ErrAlertGone is returned when the message is missing, deleted or has no alert.
var ErrAlertGone = errors.New("chat: no such alert")

// UpdateAlert moves the alert of a message to status and tells the open
// clients. For AlertAnswered it also posts answer as a reply from answerFrom
// (once: the client id is fixed per message). A move that is not allowed (see
// allowedMove) changes nothing and returns changed=false.
func (c *Core) UpdateAlert(ctx context.Context, msgID int64, status, answer string, answerFrom int64) (Message, bool, error) {
	alertMu.Lock()
	defer alertMu.Unlock()
	m, err := c.Message(ctx, msgID)
	if err != nil {
		return Message{}, false, ErrAlertGone
	}
	a, ok := ParseAlert(m.Payload)
	if !ok || m.DeletedAt != 0 {
		return m, false, ErrAlertGone
	}
	if !allowedMove(a, status) {
		return m, false, nil
	}
	answerID := a.AnswerID
	if status == AlertAnswered {
		answer = strings.TrimSpace(answer)
		if answer == "" || answerFrom <= 0 || !utf8.ValidString(answer) {
			return m, false, errors.New("chat: bad answer")
		}
		if utf8.RuneCountInString(answer) > c.env.Limits.MessageChars {
			answer = string([]rune(answer)[:c.env.Limits.MessageChars])
		}
		reply, created, err := c.insertMessage(ctx, Message{ConvID: m.ConvID, SenderID: answerFrom, Kind: "text", Body: answer, ReplyTo: m.ID,
			ClientID: fmt.Sprintf("alert-%d", m.ID), CreatedAt: c.env.Now().Unix()})
		if err != nil {
			return m, false, err
		}
		answerID = reply.ID
		if created {
			c.afterPost(ctx, reply)
		}
	}
	var p map[string]json.RawMessage
	_ = json.Unmarshal(m.Payload, &p)
	body, _ := json.Marshal(alertBody{Status: status, AnswerID: answerID})
	p["alert"] = body
	nb, _ := json.Marshal(p)
	if _, err := c.env.DB.ExecContext(ctx, `UPDATE chat_msg SET payload=? WHERE id=? AND deleted_at IS NULL`, string(nb), m.ID); err != nil {
		return m, false, err
	}
	m.Payload = nb
	c.Hub().onMessage(m) // the same frame as a new message: clients replace the message they have
	return m, true, nil
}

// allowedMove says whether an alert may go from its state to status.
func allowedMove(a Alert, status string) bool {
	switch status {
	case AlertShown, AlertNotOnPC:
		if a.Status == AlertShown && status == AlertShown {
			return false
		}
		return a.Status == AlertSent || a.Status == AlertNotOnPC && status == AlertShown
	case AlertExpired:
		return a.Level == LevelUrgent && (a.Status == AlertSent || a.Status == AlertNotOnPC)
	case AlertAnswered:
		return a.Level == LevelUrgent && a.Status != AlertAnswered
	}
	return false
}

// PendingAlerts lists the Mendesak messages the PC has not shown yet and that
// are still inside the hold time, oldest first.
func (c *Core) PendingAlerts(ctx context.Context) ([]Message, error) {
	return c.alertRows(ctx, `json_extract(payload,'$.level')='urgent' AND json_extract(payload,'$.alert.status') IN ('sent','not_on_pc') AND created_at>?`,
		c.env.Now().Unix()-AlertHoldFor)
}

// ExpireAlerts marks every Mendesak that waited longer than AlertHoldFor as
// expired and returns how many it moved.
func (c *Core) ExpireAlerts(ctx context.Context) int {
	list, err := c.alertRows(ctx, `json_extract(payload,'$.level')='urgent' AND json_extract(payload,'$.alert.status') IN ('sent','not_on_pc') AND created_at<=?`,
		c.env.Now().Unix()-AlertHoldFor)
	if err != nil {
		return 0
	}
	n := 0
	for _, m := range list {
		if _, ok, err := c.UpdateAlert(ctx, m.ID, AlertExpired, "", 0); err == nil && ok {
			n++
		}
	}
	return n
}

func (c *Core) alertRows(ctx context.Context, where string, arg any) ([]Message, error) {
	rows, err := c.env.DB.QueryContext(ctx, `SELECT `+msgCols+` FROM chat_msg WHERE deleted_at IS NULL AND `+where+` ORDER BY id`, arg)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Message
	for rows.Next() {
		m, err := scanMsg(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}


// PostAlert stores a Penting or Mendesak that the server writes on someone's
// behalf with the alert already in status (the Telegram mirror: the PC has
// shown or skipped the popup itself). The message goes out like any other.
func (c *Core) PostAlert(ctx context.Context, convID, senderID int64, body, level, status string) (Message, error) {
	if (level != LevelImportant && level != LevelUrgent) || senderID <= 0 || strings.TrimSpace(body) == "" || utf8.RuneCountInString(body) > c.env.Limits.MessageChars {
		return Message{}, errors.New("chat: bad alert")
	}
	payload, _ := json.Marshal(alertPayload{Level: level, Urgent: true, Alert: &alertBody{Status: status}})
	m, created, err := c.insertMessage(ctx, Message{ConvID: convID, SenderID: senderID, Kind: "text", Body: body, Payload: payload, CreatedAt: c.env.Now().Unix()})
	if err == nil && created {
		c.afterPost(ctx, m)
	}
	return m, err
}
