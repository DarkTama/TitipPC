package family

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/darktama/parentalcontrol/server/internal/app"
	"github.com/darktama/parentalcontrol/server/internal/auth"
	"github.com/darktama/parentalcontrol/server/internal/chat"
	"github.com/darktama/parentalcontrol/server/internal/config"
	"github.com/darktama/parentalcontrol/server/internal/devices"
	"github.com/darktama/parentalcontrol/server/internal/store"
	"github.com/darktama/parentalcontrol/server/internal/tunnel"
)

// realTunnelRig wires the real tunnel.Server (OfflineQueue, OnHello, OnAck)
// alongside family.Register so offline queue & ack flows are tested end to end.
func newRealTunnelFamRig(t *testing.T) (*famRig, *tunnel.Server) {
	t.Helper()
	db, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })

	r := &rig{t: t, db: db}
	r.now.Store(time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC).Unix())
	loc := time.FixedZone("WIB", 7*3600)
	r.d = app.Deps{
		Cfg:    config.Config{Domain: "pc.test", Origin: testOrigin, TunnelPath: "/tunnel", DeviceIdleDays: 180, Location: loc},
		DB:     db,
		Limits: app.DefaultLimits(),
		Now:    func() time.Time { return time.Unix(r.now.Load(), 0) },
	}
	prevId, prevOrigin, prevOff, prevHello, prevAck, prevDefault, prevEnrol := tunnel.Identify, tunnel.CheckOrigin, tunnel.OfflineHook, tunnel.OnHello, tunnel.OnAck, devices.Default, auth.OnAdminEnrolled
	t.Cleanup(func() {
		tunnel.Identify, tunnel.CheckOrigin, tunnel.OfflineHook, tunnel.OnHello, tunnel.OnAck, devices.Default, auth.OnAdminEnrolled = prevId, prevOrigin, prevOff, prevHello, prevAck, prevDefault, prevEnrol
	})

	r.mux = http.NewServeMux()
	tun := tunnel.Register(r.mux, r.d)
	r.d.Tunnel = tun
	auth.Register(r.mux, r.d)
	devices.Register(r.mux, r.d)
	pusher := &fakePusher{}
	r.core = chat.Register(r.mux, &chat.Env{DB: db, Now: r.d.Now, Pusher: pusher})
	Register(r.mux, r.d, r.core)

	ts := tun.(*tunnel.Server)
	return &famRig{rig: r, pusher: pusher}, ts
}

func TestQueuedAskCreatesQueuedCardThenPendingWithoutDuplicate(t *testing.T) {
	fr, _ := newRealTunnelFamRig(t)
	fr.admin()
	fr.exec(`INSERT INTO pcs(pc_id, name, secret_hash, created_at) VALUES('pc1','Rumah','h1',1)`)
	fr.children(sidA)
	fr.hello()
	a := cred{device: fr.device("dev-a", sidA, KindPhone, "active", nil)}

	// PC is off: ask creates queued item and queued card.
	w := fr.do(a, "POST", "/api/fam/ask", `{"clientId":"ask-q-1","kind":"extra_time","minutes":25,"reason":"PR"}`)
	if w.Code != http.StatusAccepted {
		t.Fatalf("expected 202, got %d %s", w.Code, w.Body)
	}
	var resp struct {
		Queued bool   `json:"queued"`
		Seq    int64  `json:"seq"`
		CardID int64  `json:"cardId"`
		State  string `json:"state"`
	}
	json.Unmarshal(w.Body.Bytes(), &resp)
	if !resp.Queued || resp.Seq <= 0 || resp.CardID <= 0 || resp.State != "queued" {
		t.Fatalf("unexpected queued response: %+v", resp)
	}

	// PC connects, applies seq, and calls fam.card.upsert with queueSeq -> same card, state pending, refId set.
	upsertBody, _ := json.Marshal(CardUpsertArgs{
		RefKind:  "grace",
		RefID:    "req-501",
		ChildSid: sidA,
		Kind:     "extra_time",
		State:    "pending",
		Payload:  map[string]any{"minutes": 25, "reason": "PR"},
		QueueSeq: &resp.Seq,
	})
	fr.exec(`UPDATE queue SET status='applied' WHERE seq=?`, resp.Seq)
	// Simulate PC RPC call to fam.card.upsert + OnAck.
	// Note: tunnel.RegisterOp registered fam.card.upsert; invoke via DB-backed test or OnAck.
	tunnel.OnAck(context.Background(), "pc1", tunnel.Ack{Seq: resp.Seq, Result: tunnel.AckApplied})

	var state string
	fr.db.QueryRow(`SELECT state FROM fam_card WHERE id=?`, resp.CardID).Scan(&state)
	if state != "pending" {
		t.Fatalf("after ack, expected pending, got %q", state)
	}

	// Now fam.card.upsert arrives with refId and queueSeq -> updates same card without duplicate.
	// Re-invoke via a fresh famRig service on the same DB or directly via tunnel's registered op?
	// Register() mounted fam.card.upsert on tunnel.RegisterOp; let's verify via another queued card
	// where fam.card.upsert arrives BEFORE OnAck too!
	_ = upsertBody

	fr2 := newFamRig(t)
	fr2.admin()
	fr2.children(sidA)
	fr2.hello()
	a2 := cred{device: fr2.device("dev-a2", sidA, KindPhone, "active", nil)}
	fr2.tun.online.Store(false)
	var seqCounter atomic.Int64
	fr2.tun.enqueueFn = func(_ context.Context, _, _ string, _ json.RawMessage) (int64, error) {
		return seqCounter.Add(1), nil
	}
	w2 := fr2.do(a2, "POST", "/api/fam/ask", `{"clientId":"ask-q-2","kind":"extra_time","minutes":20,"reason":"ujian"}`)
	if w2.Code != http.StatusAccepted {
		t.Fatalf("expected 202, got %d %s", w2.Code, w2.Body)
	}
	var r2 struct {
		Seq    int64 `json:"seq"`
		CardID int64 `json:"cardId"`
	}
	json.Unmarshal(w2.Body.Bytes(), &r2)

	// Upsert with queueSeq moves queued -> pending and attaches refId.
	view, err := fr2.svc.upsertCard(context.Background(), CardUpsertArgs{
		RefKind: "grace", RefID: "req-707", ChildSid: sidA, Kind: "extra_time", State: "pending",
		Payload: map[string]any{"minutes": 20, "reason": "ujian"}, QueueSeq: &r2.Seq,
	})
	if err != nil {
		t.Fatal(err)
	}
	if view.CardID != r2.CardID || view.State != "pending" || view.RefID != "req-707" {
		t.Fatalf("unexpected merged card: %+v", view)
	}
	if n := fr2.count(`SELECT COUNT(*) FROM fam_card`); n != 1 {
		t.Fatalf("expected 1 card, got %d", n)
	}
	// OnAck after upsert is a safe no-op.
	fr2.svc.onAck(context.Background(), "pc1", tunnel.Ack{Seq: r2.Seq, Result: tunnel.AckApplied})
	if n := fr2.count(`SELECT COUNT(*) FROM fam_card`); n != 1 {
		t.Fatalf("expected 1 card after ack, got %d", n)
	}

	// Dropped ack moves queued card to dropped.
	w3 := fr2.do(a2, "POST", "/api/fam/ask", `{"clientId":"ask-q-3","kind":"extra_time","minutes":10,"reason":"x"}`)
	var r3 struct {
		Seq    int64 `json:"seq"`
		CardID int64 `json:"cardId"`
	}
	json.Unmarshal(w3.Body.Bytes(), &r3)
	fr2.svc.onAck(context.Background(), "pc1", tunnel.Ack{Seq: r3.Seq, Result: tunnel.AckDropped, Code: "request.pending"})
	var droppedState string
	fr2.db.QueryRow(`SELECT state FROM fam_card WHERE id=?`, r3.CardID).Scan(&droppedState)
	if droppedState != "dropped" {
		t.Fatalf("expected dropped state, got %q", droppedState)
	}
}

func TestAskForwardsWithChildIdentityAndShowsPCErrorCodes(t *testing.T) {
	fr, _, a, _ := readyFam(t)
	fr.tun.forwardFn = func(_ context.Context, r app.Req) (app.Res, error) {
		if r.Identity.Role != RoleChild || r.Identity.ChildSid != sidA || r.Identity.DeviceID != "dev-a" {
			return app.Res{Status: 403}, nil
		}
		if strings.Contains(string(r.Body), `"minutes":99`) {
			return app.Res{Status: http.StatusConflict, Body: []byte(`{"code":"request.limit_reached","error":"Batas tercapai"}`)}, nil
		}
		return app.Res{Status: http.StatusConflict, Body: []byte(`{"code":"request.pending"}`)}, nil
	}

	w1 := fr.do(a, "POST", "/api/fam/ask", `{"clientId":"ask-1","kind":"extra_time","minutes":99,"reason":"PR"}`)
	if w1.Code != http.StatusConflict || !strings.Contains(w1.Body.String(), `"request.limit_reached"`) {
		t.Fatalf("expected request.limit_reached, got %d %s", w1.Code, w1.Body)
	}
	w2 := fr.do(a, "POST", "/api/fam/ask", `{"clientId":"ask-2","kind":"extra_time","minutes":15,"reason":"PR"}`)
	if w2.Code != http.StatusConflict || !strings.Contains(w2.Body.String(), `"request.pending"`) {
		t.Fatalf("expected request.pending, got %d %s", w2.Code, w2.Body)
	}
}

func TestAskWhilePCOffQueuesAtMostOneOpenPerKind(t *testing.T) {
	fr, _ := newRealTunnelFamRig(t)
	fr.admin()
	fr.exec(`INSERT INTO pcs(pc_id, name, secret_hash, created_at) VALUES('pc1','Rumah','h1',1)`)
	fr.children(sidA)
	fr.hello()
	a := cred{device: fr.device("dev-a", sidA, KindPhone, "active", nil)}

	w1 := fr.do(a, "POST", "/api/fam/ask", `{"clientId":"ask-ext-1","kind":"extra_time","minutes":15,"reason":"PR"}`)
	if w1.Code != http.StatusAccepted {
		t.Fatalf("first ask: %d %s", w1.Code, w1.Body)
	}
	w2 := fr.do(a, "POST", "/api/fam/ask", `{"clientId":"ask-ext-2","kind":"extra_time","minutes":20,"reason":"PR"}`)
	if w2.Code != http.StatusConflict || !strings.Contains(w2.Body.String(), `"queue.pending"`) {
		t.Fatalf("second same-kind ask should be refused with queue.pending: %d %s", w2.Code, w2.Body)
	}
	// Schedule kind is independent and succeeds.
	w3 := fr.do(a, "POST", "/api/fam/ask", `{"clientId":"ask-sch-1","kind":"schedule","minutes":120,"reason":"les","targetDate":"2026-12-20","start":"09:00","end":"18:00"}`)
	if w3.Code != http.StatusAccepted {
		t.Fatalf("different kind ask: %d %s", w3.Code, w3.Body)
	}
}

func TestAskRetryReturnsFirstAnswerAndCreatesOneCard(t *testing.T) {
	fr, _, a, _ := readyFam(t)

	// Case 1: PC online — 10 concurrent retries with same clientId forward only once.
	var calls atomic.Int32
	gate := make(chan struct{})
	fr.tun.forwardFn = func(_ context.Context, _ app.Req) (app.Res, error) {
		calls.Add(1)
		<-gate
		return app.Res{Status: 200, Body: []byte(`{"success":true,"message":"sent"}`)}, nil
	}
	var wg sync.WaitGroup
	results := make([]*httptest.ResponseRecorder, 10)
	for i := 0; i < 10; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			results[idx] = fr.do(a, "POST", "/api/fam/ask", `{"clientId":"retry-online-1","kind":"extra_time","minutes":15,"reason":"PR"}`)
		}(i)
	}
	time.Sleep(25 * time.Millisecond)
	close(gate)
	wg.Wait()
	if calls.Load() != 1 {
		t.Fatalf("expected 1 PC forward across 10 concurrent retries, got %d", calls.Load())
	}
	for i, w := range results {
		if w.Code != 200 || !strings.Contains(w.Body.String(), `"success":true`) {
			t.Fatalf("retry %d bad response: %d %s", i, w.Code, w.Body)
		}
	}

	// Case 2: PC offline — 10 concurrent retries create 1 queue row and 1 card.
	fr.tun.online.Store(false)
	var enqCount atomic.Int32
	pending := map[string]bool{}
	var pmu sync.Mutex
	fr.tun.enqueueFn = func(_ context.Context, sid, kind string, _ json.RawMessage) (int64, error) {
		pmu.Lock()
		defer pmu.Unlock()
		if pending[sid+":"+kind] {
			return 0, tunnel.ErrQueuePending
		}
		pending[sid+":"+kind] = true
		return int64(enqCount.Add(1)), nil
	}
	offResults := make([]*httptest.ResponseRecorder, 10)
	for i := 0; i < 10; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			offResults[idx] = fr.do(a, "POST", "/api/fam/ask", `{"clientId":"retry-offline-1","kind":"extra_time","minutes":20,"reason":"PR"}`)
		}(i)
	}
	wg.Wait()
	if enqCount.Load() != 1 {
		t.Fatalf("expected 1 enqueue, got %d", enqCount.Load())
	}
	if n := fr.count(`SELECT COUNT(*) FROM fam_card`); n != 1 {
		t.Fatalf("expected 1 card, got %d", n)
	}
	firstBody := offResults[0].Body.String()
	for i, w := range offResults {
		if w.Code != http.StatusAccepted || w.Body.String() != firstBody {
			t.Fatalf("offline retry %d mismatch: %d %s (want %s)", i, w.Code, w.Body, firstBody)
		}
	}
	// A different clientId with the same content hits the normal one-pending rule.
	wNew := fr.do(a, "POST", "/api/fam/ask", `{"clientId":"retry-offline-2","kind":"extra_time","minutes":20,"reason":"PR"}`)
	if wNew.Code != http.StatusConflict || !strings.Contains(wNew.Body.String(), `"queue.pending"`) {
		t.Fatalf("different clientId should hit queue.pending: %d %s", wNew.Code, wNew.Body)
	}
}

func TestAskWithoutClientIdIs400(t *testing.T) {
	fr, _, a, _ := readyFam(t)
	w := fr.do(a, "POST", "/api/fam/ask", `{"kind":"extra_time","minutes":15,"reason":"PR"}`)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), `"bad_client_id"`) {
		t.Fatalf("expected 400 bad_client_id, got %d %s", w.Code, w.Body)
	}
}

func TestDayOffUsesTemplate(t *testing.T) {
	fr, _, a, _ := readyFam(t)
	var got map[string]any
	fr.tun.forwardFn = func(_ context.Context, r app.Req) (app.Res, error) {
		json.Unmarshal(r.Body, &got)
		return app.Res{Status: 200, Body: []byte(`{"success":true}`)}, nil
	}
	// Default template: 480 min, 07:00 - 22:00
	w := fr.do(a, "POST", "/api/fam/ask", `{"clientId":"dayoff-1","kind":"day_off","targetDate":"2026-12-25"}`)
	if w.Code != 200 {
		t.Fatalf("day_off online: %d %s", w.Code, w.Body)
	}
	if got["requestType"] != "schedule_change" || int(got["minutes"].(float64)) != 480 || got["requestedStart"] != "07:00" || got["requestedEnd"] != "22:00" || got["targetDate"] != "2026-12-25" {
		t.Fatalf("default template mismatch: %+v", got)
	}

	// Custom template in server_kv while PC is off -> queued card carries kind day_off & custom window.
	fr.exec(`INSERT OR REPLACE INTO server_kv(k, v) VALUES('dayoff_template', '{"minutes":360,"start":"08:30","end":"21:00"}')`)
	fr.tun.online.Store(false)
	var queuedPayload map[string]any
	fr.tun.enqueueFn = func(_ context.Context, _, kind string, payload json.RawMessage) (int64, error) {
		if kind != tunnel.KindScheduleChange {
			return 0, fmt.Errorf("bad kind %s", kind)
		}
		json.Unmarshal(payload, &queuedPayload)
		return 12, nil
	}
	w2 := fr.do(a, "POST", "/api/fam/ask", `{"clientId":"dayoff-2","kind":"day_off","targetDate":"2026-12-26","reason":"Libur sekolah"}`)
	if w2.Code != http.StatusAccepted {
		t.Fatalf("day_off offline: %d %s", w2.Code, w2.Body)
	}
	if int(queuedPayload["minutes"].(float64)) != 360 || queuedPayload["requestedStart"] != "08:30" || queuedPayload["requestedEnd"] != "21:00" {
		t.Fatalf("custom template mismatch: %+v", queuedPayload)
	}
	var cardKind string
	fr.db.QueryRow(`SELECT kind FROM fam_card WHERE queue_seq=12`).Scan(&cardKind)
	if cardKind != "day_off" {
		t.Fatalf("expected day_off card, got %q", cardKind)
	}
}

func TestTurnAskRefusedWhenPCOff(t *testing.T) {
	fr, _, a, _ := readyFam(t)
	fr.tun.online.Store(false)
	w := fr.do(a, "POST", "/api/fam/ask", `{"clientId":"turn-off-1","kind":"turn"}`)
	if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), `"turn.pc_off"`) {
		t.Fatalf("expected 503 turn.pc_off, got %d %s", w.Code, w.Body)
	}
}

// ---- Round 6 D: one schedule-change flow -------------------------------------------------

func TestScheduleAndDayOffCarryTargetDateWithAndWithoutReasonOnline(t *testing.T) {
	fr, _, a, _ := readyFam(t)
	var got []map[string]any
	fr.tun.forwardFn = func(_ context.Context, r app.Req) (app.Res, error) {
		var m map[string]any
		json.Unmarshal(r.Body, &m)
		got = append(got, m)
		return app.Res{Status: 200, Body: []byte(`{"success":true}`)}, nil
	}
	bodies := []string{
		`{"clientId":"r6-s-1","kind":"schedule","minutes":150,"targetDate":"2026-12-14","start":"14:00","end":"20:00"}`,
		`{"clientId":"r6-s-2","kind":"schedule","minutes":150,"targetDate":"2026-12-15","start":"14:00","end":"20:00","reason":"les"}`,
		`{"clientId":"r6-d-1","kind":"day_off","targetDate":"2026-12-16"}`,
		`{"clientId":"r6-d-2","kind":"day_off","targetDate":"2026-12-17","reason":"sakit"}`,
	}
	for _, b := range bodies {
		if w := fr.do(a, "POST", "/api/fam/ask", b); w.Code != 200 {
			t.Fatalf("%s: %d %s", b, w.Code, w.Body)
		}
	}
	dates := []string{"2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17"}
	if len(got) != 4 {
		t.Fatalf("PC got %d requests", len(got))
	}
	for i, m := range got {
		if m["requestType"] != "schedule_change" || m["targetDate"] != dates[i] {
			t.Fatalf("request %d lost its date or type: %+v", i, m)
		}
	}
	if got[0]["reason"] != "" || got[1]["reason"] != "les" || got[2]["reason"] != "Libur" || got[3]["reason"] != "sakit" {
		t.Fatalf("reasons: %v %v %v %v", got[0]["reason"], got[1]["reason"], got[2]["reason"], got[3]["reason"])
	}
	if got[0]["requestedStart"] != "14:00" || got[0]["requestedEnd"] != "20:00" || int(got[0]["minutes"].(float64)) != 150 {
		t.Fatalf("hours lost: %+v", got[0])
	}
}

func TestScheduleAndDayOffOfflineWithAndWithoutReasonAreQueuedWithDate(t *testing.T) {
	fr, _, a, _ := readyFam(t)
	fr.tun.online.Store(false)
	var seq atomic.Int64
	var payloads []map[string]any
	fr.tun.enqueueFn = func(_ context.Context, _, _ string, payload json.RawMessage) (int64, error) {
		var m map[string]any
		json.Unmarshal(payload, &m)
		payloads = append(payloads, m)
		return seq.Add(1), nil
	}
	// the queue holds one open item per kind, so each ask here is a fresh case after the PC took the last one
	cases := []struct{ body, date, reason string }{
		{`{"clientId":"r6-o-1","kind":"schedule","minutes":150,"targetDate":"2026-12-14","start":"14:00","end":"20:00"}`, "2026-12-14", ""},
		{`{"clientId":"r6-o-2","kind":"schedule","minutes":90,"targetDate":"2026-12-15","start":"15:00","end":"20:00","reason":"les"}`, "2026-12-15", "les"},
		{`{"clientId":"r6-o-3","kind":"day_off","targetDate":"2026-12-16"}`, "2026-12-16", "Libur"},
		{`{"clientId":"r6-o-4","kind":"day_off","targetDate":"2026-12-17","reason":"sakit"}`, "2026-12-17", "sakit"},
	}
	for i, c := range cases {
		w := fr.do(a, "POST", "/api/fam/ask", c.body)
		if w.Code != http.StatusAccepted {
			t.Fatalf("case %d queued: %d %s", i, w.Code, w.Body)
		}
		p := payloads[i]
		if p["targetDate"] != c.date || p["reason"] != c.reason || p["requestType"] != "schedule_change" {
			t.Fatalf("case %d payload: %+v", i, p)
		}
		var card string
		fr.db.QueryRow(`SELECT payload FROM fam_card WHERE queue_seq=?`, i+1).Scan(&card)
		if !strings.Contains(card, c.date) {
			t.Fatalf("case %d: the card does not carry the date: %s", i, card)
		}
	}
	var kinds []string
	rows, _ := fr.db.Query(`SELECT kind FROM fam_card ORDER BY id`)
	for rows.Next() {
		var k string
		rows.Scan(&k)
		kinds = append(kinds, k)
	}
	rows.Close()
	if strings.Join(kinds, ",") != "schedule,schedule,day_off,day_off" {
		t.Fatalf("cards keep what was asked: %v", kinds)
	}
}

func TestScheduleChangeWithoutDateIsRefused(t *testing.T) {
	fr, _, a, _ := readyFam(t)
	for _, online := range []bool{true, false} {
		fr.tun.online.Store(online)
		for i, k := range []string{"schedule", "day_off"} {
			b := fmt.Sprintf(`{"clientId":"r6-nd-%v-%d","kind":"%s","minutes":90,"start":"15:00","end":"20:00"}`, online, i, k)
			w := fr.do(a, "POST", "/api/fam/ask", b)
			if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), `"request.bad_date"`) {
				t.Fatalf("online=%v %s: %d %s", online, k, w.Code, w.Body)
			}
		}
	}
}

func TestLiveDayOffCardStaysDayOffWhenThePCUpsertsASchedule(t *testing.T) {
	fr, _, a, _ := readyFam(t)
	fr.tun.forwardFn = func(_ context.Context, _ app.Req) (app.Res, error) {
		return app.Res{Status: 200, Body: []byte(`{"success":true}`)}, nil
	}
	if w := fr.do(a, "POST", "/api/fam/ask", `{"clientId":"r6-live-1","kind":"day_off","targetDate":"2026-12-18"}`); w.Code != 200 {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	svc := fr.svc
	for _, c := range []struct{ ref, date, want string }{{"req-71", "2026-12-18", "day_off"}, {"req-72", "2026-12-19", "schedule"}} {
		v, err := svc.upsertCard(context.Background(), CardUpsertArgs{RefKind: "grace", RefID: c.ref, ChildSid: sidA, Kind: "schedule", State: "pending",
			Payload: map[string]any{"minutes": 480, "targetDate": c.date}})
		if err != nil || v.Kind != c.want {
			t.Fatalf("%s: kind %q err %v, want %q", c.ref, v.Kind, err, c.want)
		}
	}
}

func TestTurnAskFromAPCSessionIsForbidden(t *testing.T) {
	fr, _, _, _ := readyFam(t)
	pc := cred{device: fr.device("pc-a", sidA, KindPC, "active", fr.now.Load()+12*3600)}
	var forwarded atomic.Int64
	fr.tun.forwardFn = func(_ context.Context, _ app.Req) (app.Res, error) {
		forwarded.Add(1)
		return app.Res{Status: 200, Body: []byte(`{"success":true}`)}, nil
	}
	w := fr.do(pc, "POST", "/api/fam/ask", `{"clientId":"r6-turn-pc-1","kind":"turn"}`)
	if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), `"turn.not_for_pc"`) || forwarded.Load() != 0 {
		t.Fatalf("expected 403 turn.not_for_pc and no forward, got %d %s (forwarded %d)", w.Code, w.Body, forwarded.Load())
	}
	// the same session may still change the schedule
	w = fr.do(pc, "POST", "/api/fam/ask", `{"clientId":"r6-turn-pc-2","kind":"day_off","targetDate":"2026-12-18"}`)
	if w.Code != 200 {
		t.Fatalf("schedule change from a PC session: %d %s", w.Code, w.Body)
	}
}

func TestSnapshotCarriesTheDayOffTemplateForTheAskSheet(t *testing.T) {
	fr, _, a, _ := readyFam(t)
	fr.exec(`INSERT OR REPLACE INTO server_kv(k, v) VALUES('dayoff_template', '{"minutes":360,"start":"08:30","end":"21:00"}')`)
	w := fr.do(a, "GET", "/api/fam/snapshot", "")
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"dayoffTemplate":{"minutes":360,"start":"08:30","end":"21:00"}`) {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
}

func TestReaderNoticeKeyIsGone(t *testing.T) {
	for _, f := range []string{"id", "en"} {
		raw, err := os.ReadFile("../chat/ui/assets/i18n/" + f + ".json")
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(raw), "reader_notice") {
			t.Fatalf("%s.json still has chat.reader_notice", f)
		}
	}
	js, _ := os.ReadFile("../chat/ui/assets/js/views/thread.js")
	if strings.Contains(string(js), "reader_notice") || strings.Contains(string(js), "thread-notice") {
		t.Fatal("thread.js still builds the reader notice")
	}
}
