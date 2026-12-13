package family

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/darktama/parentalcontrol/server/internal/chat"
)

func (fr *famRig) noticeNotifies() []NoticeArgs {
	fr.tun.mu.Lock()
	defer fr.tun.mu.Unlock()
	var out []NoticeArgs
	for _, n := range fr.tun.notifies {
		if a, ok := n.args.(NoticeArgs); ok && n.op == "chat.notice" {
			out = append(out, a)
		}
	}
	return out
}

// settle gives the hook goroutine time to run; used to prove something was NOT sent.
func settle() { time.Sleep(150 * time.Millisecond) }

func (fr *famRig) waitNotices(n int) []NoticeArgs {
	fr.t.Helper()
	for i := 0; i < 200; i++ {
		if got := fr.noticeNotifies(); len(got) >= n {
			return got
		}
		time.Sleep(10 * time.Millisecond)
	}
	fr.t.Fatalf("waited for %d chat.notice calls, got %d", n, len(fr.noticeNotifies()))
	return nil
}

func (fr *famRig) sendText(c cred, conv int64, id, body, kind string) {
	fr.t.Helper()
	w := fr.do(c, "POST", "/api/chat/msgs", fmt.Sprintf(`{"conv":%d,"clientId":%q,"kind":%q,"body":%q}`, conv, id, kind, body))
	if w.Code != 200 {
		fr.t.Fatalf("send %s: %d %s", id, w.Code, w.Body.String())
	}
}

// noQuiet gives the child a quiet window that never covers the test clock.
func (fr *famRig) noQuiet(sid string) {
	fr.exec(`INSERT OR REPLACE INTO chat_person_pref(person_id, quiet_from, quiet_to) VALUES(?,?,?)`, fr.person(RoleChild, sid), "00:00", "00:01")
}

func TestNoticeGoesToThePCOfAPCSessionRecipientForBiasaOnly(t *testing.T) {
	fr, adm, _, _ := readyFam(t)
	fr.noQuiet(sidA)
	fr.device("pc-a", sidA, KindPC, "active", fr.now.Load()+3600)
	conv := fr.directOf(sidA)

	fr.sendText(adm, conv, "adm-notice-001", "Halo, sudah makan?", "text")
	got := fr.waitNotices(1)[0]
	if got.Sid != sidA || got.ConvID != conv || got.Text != "Halo, sudah makan?" || got.MsgID <= 0 || got.From == "" {
		t.Fatalf("chat.notice args %+v", got)
	}

	fr.svc.onNoticeMessage(chat.Message{ID: 999, ConvID: conv, SenderID: fr.person(RoleAdmin, ""), Kind: "image"})
	if got := fr.waitNotices(2)[1]; got.Text != "📷 Foto" {
		t.Fatalf("image text %q", got.Text)
	}

	// Penting and Mendesak keep chat.alert and never send a notice.
	before := len(fr.noticeNotifies())
	fr.sendAs(adm, conv, "adm-notice-003", `{"level":"important"}`)
	fr.sendAs(adm, conv, "adm-notice-004", `{"level":"urgent"}`)
	fr.waitAlerts(2)
	settle()
	if n := len(fr.noticeNotifies()); n != before {
		t.Fatalf("a Penting or Mendesak sent %d notice(s)", n-before)
	}
}

func TestNoticeTextIsCutAtEightyCharacters(t *testing.T) {
	long := strings.Repeat("é", 200)
	got := NoticeText(chat.Message{Kind: "text", Body: long})
	if r := []rune(got); len(r) != NoticeTextMax || !strings.HasSuffix(got, "…") {
		t.Fatalf("len %d text %q", len(r), got)
	}
	if NoticeText(chat.Message{Kind: "text", Body: "pendek"}) != "pendek" {
		t.Fatal("a short text changed")
	}
}

func TestNoticeNeedsAPCSessionAndSkipsQuietHoursAndOfflinePC(t *testing.T) {
	fr, adm, _, _ := readyFam(t)
	conv := fr.directOf(sidA)

	// A phone device only: no notice.
	fr.noQuiet(sidA)
	fr.sendText(adm, conv, "adm-notice-010", "satu", "text")
	settle()
	if n := len(fr.noticeNotifies()); n != 0 {
		t.Fatalf("a phone got %d notices", n)
	}

	// An expired PC session: no notice.
	fr.device("pc-old", sidA, KindPC, "active", fr.now.Load()-10)
	fr.sendText(adm, conv, "adm-notice-011", "dua", "text")
	settle()
	if n := len(fr.noticeNotifies()); n != 0 {
		t.Fatalf("an expired PC session got %d notices", n)
	}

	fr.device("pc-a", sidA, KindPC, "active", fr.now.Load()+3600)

	// Quiet hours (the whole day) hold it back, like push.
	fr.exec(`UPDATE chat_person_pref SET quiet_from='00:00', quiet_to='23:59' WHERE person_id=?`, fr.person(RoleChild, sidA))
	fr.sendText(adm, conv, "adm-notice-012", "tiga", "text")
	settle()
	if n := len(fr.noticeNotifies()); n != 0 {
		t.Fatalf("quiet hours: %d notices", n)
	}

	// The PC is off: nothing queued, nothing sent.
	fr.noQuiet(sidA)
	fr.tun.online.Store(false)
	fr.sendText(adm, conv, "adm-notice-013", "empat", "text")
	settle()
	fr.tun.online.Store(true)
	if n := len(fr.noticeNotifies()); n != 0 {
		t.Fatalf("offline PC: %d notices", n)
	}
	fr.sendText(adm, conv, "adm-notice-014", "lima", "text")
	if got := fr.waitNotices(1); got[0].Text != "lima" {
		t.Fatalf("after reconnect %+v", got)
	}
}

func TestPCSessionCannotSubscribeToPush(t *testing.T) {
	fr, _, _, _ := readyFam(t)
	cookie := fr.device("pc-a", sidA, KindPC, "active", fr.now.Load()+3600)
	w := fr.do(cred{device: cookie}, "POST", "/api/chat/push/subscribe", `{"endpoint":"https://push.example/x","keys":{"p256dh":"k","auth":"a"}}`)
	if w.Code != 403 && w.Code != 503 {
		t.Fatalf("a PC session subscribed: %d", w.Code)
	}
}

func TestNoticeIsMutedWhenThePCSessionTurnedMessageSoundOff(t *testing.T) {
	fr, adm, _, _ := readyFam(t)
	fr.noQuiet(sidA)
	pc := cred{device: fr.device("pc-a", sidA, KindPC, "active", fr.now.Load()+3600)}
	conv := fr.directOf(sidA)

	fr.sendText(adm, conv, "adm-sound-001", "satu", "text")
	if got := fr.waitNotices(1)[0]; got.Mute {
		t.Fatalf("default must be sound on: %+v", got)
	}
	if w := fr.do(pc, "POST", "/api/chat/sound", `{"on":false}`); w.Code != 204 {
		t.Fatalf("sound pref: %d %s", w.Code, w.Body.String())
	}
	fr.sendText(adm, conv, "adm-sound-002", "dua", "text")
	if got := fr.waitNotices(2)[1]; !got.Mute {
		t.Fatalf("sound off must mute the card: %+v", got)
	}
	if w := fr.do(pc, "POST", "/api/chat/sound", `{"on":true}`); w.Code != 204 {
		t.Fatalf("sound pref on: %d", w.Code)
	}
	fr.sendText(adm, conv, "adm-sound-003", "tiga", "text")
	if got := fr.waitNotices(3)[2]; got.Mute {
		t.Fatalf("sound on again: %+v", got)
	}
	if w := fr.do(pc, "POST", "/api/chat/sound", `{}`); w.Code != 400 {
		t.Fatalf("missing flag: %d", w.Code)
	}
}
