package family

import (
	"context"
	"time"

	"github.com/darktama/parentalcontrol/server/internal/chat"
)

// A normal (Biasa) chat message reaches a PC session device as a small card in the corner of the PC screen.
//
//	VPS → PC: chat.notice   msgId, convId, from, text, sid (the recipient)
//
// No retry: a missed notice is fine, the message is in the chat. Penting and Mendesak keep chat.alert; the two never go together.

// NoticeTextMax is the longest text a notice carries, in characters (the cut is marked with an ellipsis).
const NoticeTextMax = 80

// NoticeArgs is the argument of chat.notice (VPS → PC).
type NoticeArgs struct {
	MsgID  int64  `json:"msgId"`
	ConvID int64  `json:"convId"`
	From   string `json:"from"`
	Text   string `json:"text"`
	Sid    string `json:"sid"`
	// Mute: the person switched "Suara pesan" off, so the card must stay silent. Absent = may sound.
	Mute bool `json:"mute,omitempty"`
}

// NoticeText is the short text of a notice: the message cut to NoticeTextMax characters, "📷 Foto" for an image.
func NoticeText(m chat.Message) string {
	if m.Kind == "image" {
		return "📷 Foto"
	}
	r := []rune(m.Body)
	if len(r) > NoticeTextMax {
		return string(r[:NoticeTextMax-1]) + "…"
	}
	return string(r)
}

func (f *familyService) registerNotices() {
	env := f.core.Env()
	env.OnMessage = append(env.OnMessage, f.onNoticeMessage)
	env.NoPush = func(p chat.Principal) bool { return p.Method == "pc_session" } // a PC session gets chat.notice, not web push
}

func (f *familyService) onNoticeMessage(m chat.Message) {
	if m.DeletedAt != 0 || m.SenderID == 0 || chat.IsUrgent(m) || (m.Kind != "text" && m.Kind != "image") {
		return
	}
	go f.dispatchNotice(m)
}

type noticeTarget struct {
	sid  string
	mute bool
}

// noticeSids returns, for each recipient who is not the sender, the sids of their active PC session devices.
func (f *familyService) noticeSids(m chat.Message) []noticeTarget {
	rows, err := f.d.DB.Query(`SELECT DISTINCT d.child_sid, m.person_id FROM chat_member m
		JOIN chat_person p ON p.id=m.person_id
		JOIN devices d ON d.kind=? AND d.status='active' AND (d.expires_at IS NULL OR d.expires_at>?)
			AND (d.person_id=m.person_id OR (p.ref IS NOT NULL AND d.child_sid=p.ref))
		WHERE m.conv_id=? AND m.mode='participant' AND m.closed_at IS NULL AND p.disabled_at IS NULL AND m.person_id<>?`,
		KindPC, f.d.Now().Unix(), m.ConvID, m.SenderID)
	if err != nil {
		return nil
	}
	type pair struct {
		sid    string
		person int64
	}
	var list []pair
	for rows.Next() {
		var p pair
		if rows.Scan(&p.sid, &p.person) == nil && p.sid != "" {
			list = append(list, p)
		}
	}
	rows.Close()
	var out []noticeTarget
	for _, p := range list {
		if f.core.HasVisibleSocket(p.person) || f.core.InQuietHours(p.person) {
			continue
		}
		out = append(out, noticeTarget{p.sid, !f.core.MessageSound(p.person)})
	}
	return out
}

func (f *familyService) dispatchNotice(m chat.Message) {
	if f.d.Tunnel == nil || !f.d.Tunnel.Online() {
		return // the PC is off: no queue
	}
	sids := f.noticeSids(m)
	if len(sids) == 0 {
		return
	}
	var from string
	f.d.DB.QueryRow(`SELECT display_name FROM chat_person WHERE id=?`, m.SenderID).Scan(&from)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for _, tg := range sids {
		_ = f.d.Tunnel.Notify(ctx, "chat.notice", NoticeArgs{MsgID: m.ID, ConvID: m.ConvID, From: from, Text: NoticeText(m), Sid: tg.sid, Mute: tg.mute})
	}
}
