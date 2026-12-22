package family

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/darktama/titippc/server/internal/chat"
)

// A manual history clear is shown in Aktivitas on the PC. It goes there like the other things that happen on the
// VPS (device.linked, admin.session.started): as a call over the tunnel. Unlike those it is kept until the PC
// answered it, so a PC that is off gets it at its next hello.
//
//	VPS → PC: chat.cleared   id, at, by, what, range, group, chat, msgs, imgs

// OpChatCleared is the VPS → PC op of a manual history clear.
const OpChatCleared = "chat.cleared"

// pcEventKeep is how long an event waits for the PC before it is dropped.
const pcEventKeep = 90 * 24 * time.Hour

// ClearedArgs is the argument of chat.cleared. It never carries message content.
type ClearedArgs struct {
	ID    int64  `json:"id"`
	At    int64  `json:"at"`
	By    string `json:"by"`
	What  string `json:"what"`  // "all" or "photos"
	Range string `json:"range"` // "all", "1w", "1m" or "3m"
	// All: every conversation. Group: the family group. Otherwise Chat names the two people of the conversation.
	All   bool   `json:"all,omitempty"`
	Group bool   `json:"group,omitempty"`
	Chat  string `json:"chat,omitempty"`
	Msgs  int64  `json:"msgs"`
	Imgs  int64  `json:"imgs"`
}

func (f *familyService) onClear(req chat.ClearRequest, done chat.ClearCounts, at time.Time) {
	a := ClearedArgs{At: at.Unix(), By: AdminName(f.d.DB), What: req.What, Range: req.Range, All: req.Conv == 0, Msgs: done.Messages, Imgs: done.Images}
	if req.Conv > 0 {
		a.Group, a.Chat = f.convLabel(req.Conv)
	}
	raw, err := json.Marshal(a)
	if err != nil {
		return
	}
	if _, err := f.d.DB.Exec(`INSERT INTO fam_pc_event(op, args, created_at) VALUES(?,?,?)`, OpChatCleared, string(raw), at.Unix()); err != nil {
		if f.d.Log != nil {
			f.d.Log.Warn("history clear not queued for the PC", "err", err.Error())
		}
		return
	}
	go f.flushPCEvents()
}

// convLabel says which conversation: the family group, or the names of the people who write in it.
func (f *familyService) convLabel(conv int64) (group bool, names string) {
	var kind string
	if f.d.DB.QueryRow(`SELECT kind FROM chat_conv WHERE id=?`, conv).Scan(&kind) != nil {
		return false, ""
	}
	if kind == "group" {
		return true, ""
	}
	rows, err := f.d.DB.Query(`SELECT p.display_name FROM chat_member m JOIN chat_person p ON p.id=m.person_id
		WHERE m.conv_id=? AND m.mode='participant' ORDER BY p.id`, conv)
	if err != nil {
		return false, ""
	}
	defer rows.Close()
	var list []string
	for rows.Next() {
		var n string
		if rows.Scan(&n) == nil {
			list = append(list, n)
		}
	}
	return false, strings.Join(list, " & ")
}

// flushPCEvents sends what waits for the PC, oldest first. An event leaves the queue only when the PC answered it;
// a PC that does not know the op (an older version) keeps it waiting.
func (f *familyService) flushPCEvents() {
	f.pcEvents.Lock()
	defer f.pcEvents.Unlock()
	f.d.DB.Exec(`DELETE FROM fam_pc_event WHERE created_at<?`, f.d.Now().Add(-pcEventKeep).Unix())
	for f.d.Tunnel != nil && f.d.Tunnel.Online() {
		var id int64
		var op, raw string
		if f.d.DB.QueryRow(`SELECT id, op, args FROM fam_pc_event ORDER BY id LIMIT 1`).Scan(&id, &op, &raw) != nil {
			return
		}
		var a ClearedArgs
		if json.Unmarshal([]byte(raw), &a) != nil {
			f.d.DB.Exec(`DELETE FROM fam_pc_event WHERE id=?`, id)
			continue
		}
		a.ID = id
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		_, err := f.d.Tunnel.Call(ctx, op, a)
		cancel()
		if err != nil {
			return
		}
		f.d.DB.Exec(`DELETE FROM fam_pc_event WHERE id=?`, id)
	}
}
