package chat

import (
	"context"
	"encoding/json"
	"testing"
	"time"
)

// presenceFrameFor reads frames until the presence frame for personID arrives.
func presenceFrameFor(t *testing.T, tc *testConn, personID int64) map[string]any {
	t.Helper()
	for i := 0; i < 20; i++ {
		f := tc.read()
		if f["t"] == "presence" && int64(f["personId"].(float64)) == personID {
			return f
		}
	}
	t.Fatalf("no presence frame for %d", personID)
	return nil
}

func lastSeenRow(r *hubRig, id int64) int64 {
	var v int64
	_ = r.db.QueryRow(`SELECT last_seen_at FROM chat_last_seen WHERE person_id=?`, id).Scan(&v)
	return v
}

func TestPresenceOnlineOfflineFramesAndReadyMembers(t *testing.T) {
	r := newHubRig(t, nil)
	adm, _ := r.dialAs(r.admin.ID, "")
	adm.write(map[string]any{"t": "focus", "visible": true})
	b, _ := r.dialAs(r.b.ID, "")
	b.write(map[string]any{"t": "focus", "visible": true})
	presenceFrameFor(t, adm, r.b.ID) // b came online, the admin hears it

	a, _ := r.dialAs(r.a.ID, "")
	// a socket of a page that is not visible does not count as online
	adm.expectNone(150 * time.Millisecond)
	a.write(map[string]any{"t": "focus", "visible": true})
	f := presenceFrameFor(t, adm, r.a.ID)
	if f["online"] != true {
		t.Fatalf("a online frame: %v", f)
	}
	if g := presenceFrameFor(t, b, r.a.ID); g["online"] != true { // children see each other (owner decision)
		t.Fatalf("b sees a: %v", g)
	}

	// the member list of a fresh ready frame carries the presence
	_, ready := r.dialAs(r.admin.ID, "cred-2")
	var seen bool
	for _, c := range ready["convs"].([]any) {
		for _, m := range c.(map[string]any)["members"].([]any) {
			mm := m.(map[string]any)
			if int64(mm["personId"].(float64)) == r.a.ID {
				seen = true
				if mm["online"] != true {
					t.Fatalf("ready member a not online: %v", mm)
				}
			}
		}
	}
	if !seen {
		t.Fatal("a not in the ready members")
	}

	// hidden page: offline, with last_seen_at
	r.now.Store(1_800_000_100)
	a.write(map[string]any{"t": "focus", "visible": false})
	f = presenceFrameFor(t, adm, r.a.ID)
	if f["online"] != false || int64(f["lastSeenAt"].(float64)) != 1_800_000_100 {
		t.Fatalf("a offline frame: %v", f)
	}
	if got := lastSeenRow(r, r.a.ID); got != 1_800_000_100 {
		t.Fatalf("last_seen_at row = %d", got)
	}
	// and the REST load reports it
	w := r.restDo(r.admin.ID, "GET", "/api/chat/me", "")
	var me struct {
		Convs []struct {
			Members []struct {
				PersonID   int64
				Online     bool
				LastSeenAt int64
			}
		}
	}
	if err := json.Unmarshal(w.Body.Bytes(), &me); err != nil {
		t.Fatal(err)
	}
	var ok bool
	for _, c := range me.Convs {
		for _, m := range c.Members {
			if m.PersonID == r.a.ID {
				ok = true
				if m.Online || m.LastSeenAt != 1_800_000_100 {
					t.Fatalf("me member a: %+v", m)
				}
			}
		}
	}
	if !ok {
		t.Fatal("a missing from /api/chat/me")
	}

	// closing the last visible socket is offline as well
	r.now.Store(1_800_000_200)
	b.ws.CloseNow()
	f = presenceFrameFor(t, adm, r.b.ID)
	if f["online"] != false || int64(f["lastSeenAt"].(float64)) != 1_800_000_200 {
		t.Fatalf("b closed frame: %v", f)
	}
}

func TestPresenceLastSeenWritesAreThrottledToOncePerMinute(t *testing.T) {
	r := newHubRig(t, nil)
	adm, _ := r.dialAs(r.admin.ID, "")
	adm.write(map[string]any{"t": "focus", "visible": true})
	a, _ := r.dialAs(r.a.ID, "")
	flip := func(vis bool, now int64) map[string]any {
		r.now.Store(now)
		a.write(map[string]any{"t": "focus", "visible": vis})
		return presenceFrameFor(t, adm, r.a.ID)
	}
	flip(true, 1_800_000_000)
	flip(false, 1_800_000_010)
	if got := lastSeenRow(r, r.a.ID); got != 1_800_000_010 {
		t.Fatalf("first write = %d", got)
	}
	flip(true, 1_800_000_020)
	f := flip(false, 1_800_000_030) // 20 s after the write: not written again
	if got := lastSeenRow(r, r.a.ID); got != 1_800_000_010 {
		t.Fatalf("throttled write happened: %d", got)
	}
	if int64(f["lastSeenAt"].(float64)) != 1_800_000_030 {
		t.Fatalf("the frame must still carry the fresh moment: %v", f)
	}
	flip(true, 1_800_000_100)
	flip(false, 1_800_000_080+40) // a minute after the first write: written
	if got := lastSeenRow(r, r.a.ID); got != 1_800_000_120 {
		t.Fatalf("write after a minute = %d", got)
	}
}

// The admin reading a chat between two children is invisible to them: no frame, no member entry.
// The admin sees everyone, and nobody learns the presence of a person they share no conversation with.
func TestPresenceHiddenObserverAndNoStrangers(t *testing.T) {
	r := newHubRig(t, nil)
	ctx := context.Background()
	c := mustPerson(t, r.core, "member", "c", "Cici")
	d := mustPerson(t, r.core, "member", "d", "Dodo")
	e := mustPerson(t, r.core, "member", "e", "Edo")
	cd, _ := r.core.EnsureDirect(ctx, c.ID, d.ID)
	if err := r.core.AddObserver(ctx, cd, r.admin.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := r.core.EnsureDirect(ctx, r.admin.ID, e.ID); err != nil { // e shares nothing with c or d
		t.Fatal(err)
	}

	cc, _ := r.dialAs(c.ID, "")
	dd, dReady := r.dialAs(d.ID, "")
	ee, _ := r.dialAs(e.ID, "")
	adm, _ := r.dialAs(r.admin.ID, "")

	// the observer shows up for nobody in the children's ready frame
	for _, cv := range dReady["convs"].([]any) {
		for _, m := range cv.(map[string]any)["members"].([]any) {
			if int64(m.(map[string]any)["personId"].(float64)) == r.admin.ID {
				t.Fatalf("observer listed for a child: %v", m)
			}
		}
	}

	adm.write(map[string]any{"t": "focus", "visible": true}) // the observer comes online
	cc.expectNone(200 * time.Millisecond)
	dd.expectNone(100 * time.Millisecond)
	if f := presenceFrameFor(t, ee, r.admin.ID); f["online"] != true { // e has a normal direct chat with the admin
		t.Fatalf("e must see the admin: %v", f)
	}

	cc.write(map[string]any{"t": "focus", "visible": true})
	if f := presenceFrameFor(t, dd, c.ID); f["online"] != true {
		t.Fatalf("d must see c: %v", f)
	}
	if f := presenceFrameFor(t, adm, c.ID); f["online"] != true {
		t.Fatalf("the admin must see c: %v", f)
	}
	ee.expectNone(200 * time.Millisecond) // e shares no conversation with c

	// the admin goes away: still nothing for the children in the observed chat
	adm.write(map[string]any{"t": "focus", "visible": false})
	cc.expectNone(150 * time.Millisecond)
	dd.expectNone(50 * time.Millisecond)
}
