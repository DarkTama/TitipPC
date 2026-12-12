package chat

import (
	"context"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
)

func (r *rig) sendAlert(as, conv int64, clientID, body, payload string) *httptest.ResponseRecorder {
	return r.do(as, "POST", "/api/chat/msgs", fmt.Sprintf(`{"conv":%d,"clientId":%q,"kind":"text","body":%q,"payload":%s}`, conv, clientID, body, payload))
}

func TestOnlyTheAdminMaySendPentingOrMendesak(t *testing.T) {
	r := newRig(t)
	for _, level := range []string{"important", "urgent"} {
		w := r.sendAlert(r.a.ID, r.directA, "client-"+level, "tolong", fmt.Sprintf(`{"level":%q}`, level))
		if w.Code != 403 {
			t.Fatalf("a child sending %s: %d %s", level, w.Code, w.Body)
		}
	}
	if r.count(r.directA) != 0 {
		t.Fatal("a refused alert was stored")
	}
	m := msgOf(t, r.sendAlert(r.admin.ID, r.directA, "client-admin-1", "penting", `{"level":"important"}`))
	a, ok := ParseAlert(m.Payload)
	if !ok || a.Level != LevelImportant || a.Status != AlertSent {
		t.Fatalf("stored alert %+v %v", a, ok)
	}
}

func TestAChildCannotSpoofTheUrgentFlag(t *testing.T) {
	r := newRig(t)
	m := msgOf(t, r.sendAlert(r.a.ID, r.directA, "client-spoof1", "hi", `{"urgent":true,"level":"normal","alert":{"status":"answered"}}`))
	if len(m.Payload) != 0 {
		t.Fatalf("payload kept: %s", m.Payload)
	}
	if isUrgent(Message{Kind: "text", Payload: m.Payload}) {
		t.Fatal("urgent")
	}
}

func TestAlertOptionsAreValidated(t *testing.T) {
	r := newRig(t)
	bad := map[string]string{
		"seven":     `{"level":"urgent","options":["1","2","3","4","5","6","7"]}`,
		"long":      `{"level":"urgent","options":["` + strings.Repeat("x", 61) + `"]}`,
		"pipe":      `{"level":"urgent","options":["a|b"]}`,
		"empty":     `{"level":"urgent","options":["  "]}`,
		"penting":   `{"level":"important","options":["Oke"]}`,
		"normal":    `{"level":"normal","options":["Oke"]}`,
		"bad level": `{"level":"loud"}`,
	}
	i := 0
	for name, p := range bad {
		i++
		if w := r.sendAlert(r.admin.ID, r.directA, fmt.Sprintf("client-bad-%02d", i), "x", p); w.Code != 400 {
			t.Errorf("%s: %d %s", name, w.Code, w.Body)
		}
	}
	ok := r.sendAlert(r.admin.ID, r.directA, "client-good-1", "x", `{"level":"urgent","options":["Oke","Nanti ya"," "]}`)
	if ok.Code != 400 {
		t.Fatalf("a blank option must fail: %d", ok.Code)
	}
	good := msgOf(t, r.sendAlert(r.admin.ID, r.directA, "client-good-2", "x", `{"level":"urgent","options":["Oke ","Nanti ya"]}`))
	a, _ := ParseAlert(good.Payload)
	if len(a.Options) != 2 || a.Options[0] != "Oke" {
		t.Fatalf("options %v", a.Options)
	}
}

func TestPentingAndMendesakPushAtOnceAndIgnoreQuietHours(t *testing.T) {
	for _, level := range []string{LevelImportant, LevelUrgent} {
		m := Message{Kind: "text", Payload: []byte(fmt.Sprintf(`{"level":%q,"urgent":true,"alert":{"status":"sent"}}`, level))}
		if !isUrgent(m) {
			t.Errorf("%s is not urgent", level)
		}
		b := pushPayload(PushMessage{Title: "A", Body: "b", Level: level})
		if !strings.Contains(string(b), `"level":"`+level+`"`) {
			t.Errorf("push payload lacks the level: %s", b)
		}
	}
	if string(pushPayload(PushMessage{Title: "A"})) != `{"title":"A","body":"","tag":"","url":"","convId":0,"msgId":0}` {
		t.Error("a normal push changed shape")
	}
}

func TestAnswerCreatesTheReplyAndStatusMoves(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	m := msgOf(t, r.sendAlert(r.admin.ID, r.directA, "client-urg-01", "Matikan", `{"level":"urgent","options":["Oke"]}`))
	if _, ok, err := r.core.UpdateAlert(ctx, m.ID, AlertShown, "", 0); err != nil || !ok {
		t.Fatalf("shown: %v %v", ok, err)
	}
	if _, ok, _ := r.core.UpdateAlert(ctx, m.ID, AlertNotOnPC, "", 0); ok {
		t.Fatal("shown must not go back to not_on_pc")
	}
	got, ok, err := r.core.UpdateAlert(ctx, m.ID, AlertAnswered, "Oke, segera logout", r.a.ID)
	if err != nil || !ok {
		t.Fatalf("answer: %v %v", ok, err)
	}
	a, _ := ParseAlert(got.Payload)
	if a.Status != AlertAnswered || a.AnswerID == 0 {
		t.Fatalf("alert %+v", a)
	}
	reply, err := r.core.Message(ctx, a.AnswerID)
	if err != nil || reply.ReplyTo != m.ID || reply.SenderID != r.a.ID || reply.Body != "Oke, segera logout" || reply.ConvID != r.directA {
		t.Fatalf("reply %+v %v", reply, err)
	}
	// The same answer twice makes no second reply.
	if _, ok, _ := r.core.UpdateAlert(ctx, m.ID, AlertAnswered, "Oke, segera logout", r.a.ID); ok {
		t.Fatal("answered twice")
	}
	if r.count(r.directA) != 2 {
		t.Fatalf("messages: %d", r.count(r.directA))
	}
	// The child's own list shows the status too (the payload carries it).
	var list struct{ Msgs []MsgView }
	_ = list
	w := r.do(r.a.ID, "GET", fmt.Sprintf("/api/chat/msgs?conv=%d", r.directA), "")
	if !strings.Contains(w.Body.String(), `"status":"answered"`) {
		t.Fatalf("list: %s", w.Body)
	}
}

func TestPentingCannotBeAnswered(t *testing.T) {
	r := newRig(t)
	m := msgOf(t, r.sendAlert(r.admin.ID, r.directA, "client-imp-01", "Hai", `{"level":"important"}`))
	if _, ok, _ := r.core.UpdateAlert(context.Background(), m.ID, AlertAnswered, "x", r.a.ID); ok {
		t.Fatal("a Penting has no answer")
	}
	if _, ok, _ := r.core.UpdateAlert(context.Background(), m.ID, AlertExpired, "", 0); ok {
		t.Fatal("a Penting is not held, so it cannot expire")
	}
}

func TestMendesakExpiresAfterAnHourAndOnlyWhenWaiting(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	waiting := msgOf(t, r.sendAlert(r.admin.ID, r.directA, "client-exp-001", "a", `{"level":"urgent"}`))
	shown := msgOf(t, r.sendAlert(r.admin.ID, r.directA, "client-exp-002", "b", `{"level":"urgent"}`))
	if _, ok, _ := r.core.UpdateAlert(ctx, shown.ID, AlertShown, "", 0); !ok {
		t.Fatal("shown")
	}
	r.core.UpdateAlert(ctx, waiting.ID, AlertNotOnPC, "", 0)
	r.now.Add(AlertHoldFor - 60)
	if n := r.core.ExpireAlerts(ctx); n != 0 {
		t.Fatalf("expired early: %d", n)
	}
	if p, _ := r.core.PendingAlerts(ctx); len(p) != 1 || p[0].ID != waiting.ID {
		t.Fatalf("pending %v", p)
	}
	r.now.Add(120)
	if n := r.core.ExpireAlerts(ctx); n != 1 {
		t.Fatalf("expired %d, want 1", n)
	}
	m, _ := r.core.Message(ctx, waiting.ID)
	if a, _ := ParseAlert(m.Payload); a.Status != AlertExpired {
		t.Fatalf("status %s", a.Status)
	}
	m, _ = r.core.Message(ctx, shown.ID)
	if a, _ := ParseAlert(m.Payload); a.Status != AlertShown {
		t.Fatalf("a popup that is up must stay shown, got %s", a.Status)
	}
	if p, _ := r.core.PendingAlerts(ctx); len(p) != 0 {
		t.Fatalf("pending after expiry %v", p)
	}
	// An answer still lands after the window (the popup was up).
	if _, ok, err := r.core.UpdateAlert(ctx, shown.ID, AlertAnswered, "ok", r.a.ID); !ok || err != nil {
		t.Fatalf("late answer %v %v", ok, err)
	}
}
