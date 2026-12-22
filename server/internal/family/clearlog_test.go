package family

import (
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"
)

// pc records what the PC was told; answer is what it replies (nil: it took the event).
type clearedPC struct {
	mu     sync.Mutex
	got    []ClearedArgs
	answer error
}

func (p *clearedPC) call(op string, args any) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if a, ok := args.(ClearedArgs); ok && op == OpChatCleared {
		if p.answer == nil {
			p.got = append(p.got, a)
		}
		return p.answer
	}
	return nil
}

func (p *clearedPC) taken() []ClearedArgs {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]ClearedArgs(nil), p.got...)
}

func TestManualClearReachesThePCOnceAlsoLater(t *testing.T) {
	fr, adm, _, _ := readyFam(t)
	pc := &clearedPC{}
	fr.tun.mu.Lock()
	fr.tun.callFn = pc.call
	fr.tun.mu.Unlock()
	conv := fr.directOf(sidA)
	fr.sendText(adm, conv, "adm-clear-0001", "rahasia sekali", "text")
	waiting := func() (n int) {
		fr.db.QueryRow(`SELECT COUNT(*) FROM fam_pc_event`).Scan(&n)
		return n
	}
	clear := func(body string) {
		t.Helper()
		if w := fr.do(adm, "POST", "/api/chat/admin/clear", body); w.Code != 200 {
			t.Fatalf("clear %d %s", w.Code, w.Body.String())
		}
	}

	// The PC is off: nothing is lost, the event waits.
	fr.tun.online.Store(false)
	clear(`{"what":"all","conv":` + jsonInt(conv) + `,"range":"all"}`)
	settle()
	if len(pc.taken()) != 0 || waiting() != 1 {
		t.Fatalf("offline: taken %d, waiting %d", len(pc.taken()), waiting())
	}

	// An older PC does not know the op: the event stays for after its update.
	fr.tun.online.Store(true)
	pc.answer = errors.New("unsupported_op")
	fr.svc.flushPCEvents()
	if waiting() != 1 {
		t.Fatalf("old PC: waiting %d", waiting())
	}

	// The PC takes it: once, however often it says hello again.
	pc.answer = nil
	fr.svc.flushPCEvents()
	fr.svc.flushPCEvents()
	got := pc.taken()
	if len(got) != 1 || waiting() != 0 {
		t.Fatalf("taken %d, waiting %d", len(got), waiting())
	}
	a := got[0]
	if a.ID <= 0 || a.At != fr.now.Load() || a.By == "" || a.What != "all" || a.Range != "all" || a.All || a.Group || a.Chat == "" || a.Msgs < 1 {
		t.Fatalf("args %+v", a)
	}
	raw, _ := json.Marshal(a)
	if strings.Contains(string(raw), "rahasia") {
		t.Fatalf("message content in the event: %s", raw)
	}

	// With the PC there it goes at once; "every conversation" says so.
	clear(`{"what":"photos","conv":0,"range":"1w"}`)
	for i := 0; i < 200 && len(pc.taken()) < 2; i++ {
		time.Sleep(10 * time.Millisecond)
	}
	got = pc.taken()
	if len(got) != 2 || !got[1].All || got[1].What != "photos" || got[1].Range != "1w" || got[1].Chat != "" {
		t.Fatalf("second %+v", got)
	}

	// Kept for 90 days at most.
	fr.tun.online.Store(false)
	clear(`{"what":"all","conv":0,"range":"all"}`)
	fr.db.Exec(`UPDATE fam_pc_event SET created_at=?`, fr.now.Load()-91*86400)
	fr.svc.flushPCEvents()
	if waiting() != 0 {
		t.Fatalf("an old event is still there")
	}
}

func jsonInt(v int64) string {
	b, _ := json.Marshal(v)
	return string(b)
}
