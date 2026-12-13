package family

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/darktama/parentalcontrol/server/internal/chat"
)

func (fr *famRig) alertNotifies() []AlertArgs {
	fr.tun.mu.Lock()
	defer fr.tun.mu.Unlock()
	var out []AlertArgs
	for _, n := range fr.tun.notifies {
		if a, ok := n.args.(AlertArgs); ok && n.op == "chat.alert" {
			out = append(out, a)
		}
	}
	return out
}

func (fr *famRig) waitAlerts(n int) []AlertArgs {
	fr.t.Helper()
	for i := 0; i < 200; i++ {
		if got := fr.alertNotifies(); len(got) >= n {
			return got
		}
		time.Sleep(10 * time.Millisecond)
	}
	fr.t.Fatalf("waited for %d chat.alert calls, got %d", n, len(fr.alertNotifies()))
	return nil
}

func (fr *famRig) directOf(sid string) int64 {
	var conv int64
	// The chat with the admin: a child also has private chats with the other children, where the admin only observes.
	fr.db.QueryRow(`SELECT conv_id FROM chat_member WHERE person_id=? AND conv_id IN (SELECT conv_id FROM chat_member WHERE person_id=? AND mode='participant' AND conv_id IN (SELECT id FROM chat_conv WHERE kind='direct'))`,
		fr.person(RoleChild, sid), fr.person(RoleAdmin, "")).Scan(&conv)
	return conv
}

func (fr *famRig) sendAs(c cred, conv int64, id, payload string) (int, int64) {
	w := fr.do(c, "POST", "/api/chat/msgs", fmt.Sprintf(`{"conv":%d,"clientId":%q,"kind":"text","body":"Matikan PC","payload":%s}`, conv, id, payload))
	var res struct{ Msg chat.MsgView }
	json.Unmarshal(w.Body.Bytes(), &res)
	return w.Code, res.Msg.ID
}

func (fr *famRig) alertOf(id int64) chat.Alert {
	m, err := fr.core.Message(context.Background(), id)
	if err != nil {
		fr.t.Fatal(err)
	}
	a, _ := chat.ParseAlert(m.Payload)
	return a
}

func TestAlertGoesToThePCAndTheAnswerComesBackAsAReply(t *testing.T) {
	fr, adm, a, _ := readyFam(t)
	conv := fr.directOf(sidA)
	if code, _ := fr.sendAs(a, conv, "child-alert-1", `{"level":"urgent"}`); code != 403 {
		t.Fatalf("a child sent a Mendesak: %d", code)
	}
	code, id := fr.sendAs(adm, conv, "adm-alert-0001", `{"level":"urgent","options":["Oke","Nanti"]}`)
	if code != 200 {
		t.Fatalf("send %d", code)
	}
	got := fr.waitAlerts(1)[0]
	if got.MsgID != id || got.ChildSid != sidA || got.Level != "urgent" || got.Text != "Matikan PC" || len(got.Options) != 2 || got.AdminName == "" {
		t.Fatalf("chat.alert args %+v", got)
	}
	raw := func(v any) json.RawMessage { b, _ := json.Marshal(v); return b }
	if _, err := fr.svc.handleAlertUpdateOp(context.Background(), "pc1", raw(AlertUpdateArgs{MsgID: id, Status: "shown"})); err != nil {
		t.Fatal(err)
	}
	if s := fr.alertOf(id).Status; s != chat.AlertShown {
		t.Fatalf("status %s", s)
	}
	if _, err := fr.svc.handleAlertUpdateOp(context.Background(), "pc1", raw(AlertUpdateArgs{MsgID: id, Status: "answered"})); err == nil {
		t.Fatal("an answer needs text")
	}
	if _, err := fr.svc.handleAlertUpdateOp(context.Background(), "pc1", raw(AlertUpdateArgs{MsgID: id, Status: "answered", Text: "Oke, segera logout"})); err != nil {
		t.Fatal(err)
	}
	al := fr.alertOf(id)
	if al.Status != chat.AlertAnswered || al.AnswerID == 0 {
		t.Fatalf("alert %+v", al)
	}
	reply, _ := fr.core.Message(context.Background(), al.AnswerID)
	if reply.ReplyTo != id || reply.SenderID != fr.person(RoleChild, sidA) || reply.Body != "Oke, segera logout" {
		t.Fatalf("reply %+v", reply)
	}
	if _, err := fr.svc.handleAlertUpdateOp(context.Background(), "pc1", raw(AlertUpdateArgs{MsgID: 99999, Status: "shown"})); err == nil {
		t.Fatal("unknown message")
	}
}

func TestPentingIsSentButNotHeldWhenThePCIsOff(t *testing.T) {
	fr, adm, _, _ := readyFam(t)
	conv := fr.directOf(sidA)
	fr.tun.online.Store(false)
	code, id := fr.sendAs(adm, conv, "adm-alert-0002", `{"level":"important"}`)
	if code != 200 {
		t.Fatalf("send %d", code)
	}
	for i := 0; i < 200 && fr.alertOf(id).Status != chat.AlertAway; i++ {
		time.Sleep(10 * time.Millisecond)
	}
	if s := fr.alertOf(id).Status; s != chat.AlertAway {
		t.Fatalf("status %s", s)
	}
	fr.tun.online.Store(true)
	fr.svc.redeliverAlerts()
	if n := len(fr.alertNotifies()); n != 0 {
		t.Fatalf("a Penting was held and sent again (%d)", n)
	}
}

func TestMendesakIsSentAgainWhenThePCReconnectsWithinTheHour(t *testing.T) {
	fr, adm, _, _ := readyFam(t)
	conv := fr.directOf(sidA)
	fr.tun.online.Store(false)
	_, id := fr.sendAs(adm, conv, "adm-alert-0003", `{"level":"urgent","options":["Oke"]}`)
	for i := 0; i < 200 && fr.alertOf(id).Status != chat.AlertAway; i++ {
		time.Sleep(10 * time.Millisecond)
	}
	// An older one, past the hour, must not come back; it is marked expired instead.
	_, old := fr.sendAs(adm, conv, "adm-alert-0004", `{"level":"urgent"}`)
	for i := 0; i < 200 && fr.alertOf(old).Status != chat.AlertAway; i++ { // let its own dispatch finish while the PC is still off
		time.Sleep(10 * time.Millisecond)
	}
	fr.db.Exec(`UPDATE chat_msg SET created_at=? WHERE id=?`, fr.now.Load()-3700, old)
	fr.tun.online.Store(true)
	fr.svc.redeliverAlerts()
	got := fr.alertNotifies()
	if len(got) != 1 || got[0].MsgID != id || got[0].ChildSid != sidA || len(got[0].Options) != 1 {
		t.Fatalf("re-delivered %+v", got)
	}
	if s := fr.alertOf(old).Status; s != chat.AlertExpired {
		t.Fatalf("old alert status %s", s)
	}
	if s := fr.alertOf(id).Status; s != chat.AlertAway {
		t.Fatalf("status %s", s)
	}
}

func TestTelegramMirrorPostsAnAdminPentingWithoutCallingThePC(t *testing.T) {
	fr, adm, a, _ := readyFam(t)
	raw, _ := json.Marshal(AlertPostArgs{ChildSid: sidA, Text: "Makan dulu", Level: "important", Status: "shown"})
	if _, err := fr.svc.handleAlertPostOp(context.Background(), "pc1", raw); err != nil {
		t.Fatal(err)
	}
	var id, sender int64
	fr.db.QueryRow(`SELECT id, sender_id FROM chat_msg WHERE body='Makan dulu'`).Scan(&id, &sender)
	if id == 0 || sender != fr.person(RoleAdmin, "") {
		t.Fatalf("message %d from %d", id, sender)
	}
	if al := fr.alertOf(id); al.Level != chat.LevelImportant || al.Status != chat.AlertShown {
		t.Fatalf("alert %+v", al)
	}
	time.Sleep(50 * time.Millisecond)
	if n := len(fr.alertNotifies()); n != 0 {
		t.Fatalf("the PC was called again (%d)", n)
	}
	w := fr.do(a, "GET", fmt.Sprintf("/api/chat/msgs?conv=%d", fr.directOf(sidA)), "")
	if w.Code != 200 {
		t.Fatalf("child list %d", w.Code)
	}
	_ = adm
	away, _ := json.Marshal(AlertPostArgs{ChildSid: sidA, Text: "Anak di luar", Level: "important", Status: "not_on_pc"})
	if _, err := fr.svc.handleAlertPostOp(context.Background(), "pc1", away); err != nil {
		t.Fatal(err)
	}
	var id2 int64
	fr.db.QueryRow(`SELECT id FROM chat_msg WHERE body='Anak di luar'`).Scan(&id2)
	if s := fr.alertOf(id2).Status; s != chat.AlertAway {
		t.Fatalf("wire not_on_pc became %q", s)
	}
	bad, _ := json.Marshal(AlertPostArgs{ChildSid: sidA, Text: "x", Level: "urgent", Status: "shown"})
	if _, err := fr.svc.handleAlertPostOp(context.Background(), "pc1", bad); err == nil {
		t.Fatal("only Penting is mirrored")
	}
}

func TestPresetsFromThePCReachTheAdminsMeta(t *testing.T) {
	fr, _, _, _ := readyFam(t)
	raw, _ := json.Marshal(AlertPresetsArgs{Presets: []string{"Oke, segera", "a|b", " ", "Nanti ya", "3", "4", "5", "6", "7"}})
	if _, err := fr.svc.handleAlertPresetsOp(context.Background(), "pc1", raw); err != nil {
		t.Fatal(err)
	}
	got := alertPresets(fr.db)
	if len(got) != 6 || got[0] != "Oke, segera" || got[1] != "Nanti ya" {
		t.Fatalf("presets %v", got)
	}
}
