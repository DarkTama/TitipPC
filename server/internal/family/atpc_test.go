package family

import (
	"context"
	"encoding/json"
	"sync/atomic"
	"testing"

	"github.com/darktama/parentalcontrol/server/internal/chat"
)

type fakeSockets struct{ open atomic.Int64 } // the person id that has a PC chat window open (0: none)

func (s *fakeSockets) HasSocket(id int64, method string) bool {
	return method == methodPCSes && s.open.Load() == id
}

func lastAtPC(t *testing.T, fr *famRig, adminID int64) []int64 {
	t.Helper()
	frames := fr.hub.personFrames(adminID)
	for i := len(frames) - 1; i >= 0; i-- {
		if m, ok := frames[i].(map[string]any); ok && m["t"] == frameAtPC {
			return m["persons"].([]int64)
		}
	}
	t.Fatal("no atpc frame sent to the admin")
	return nil
}

func hasPerson(ids []int64, id int64) bool {
	for _, x := range ids {
		if x == id {
			return true
		}
	}
	return false
}

func TestAtPCFromSnapshotAndPCChatWindow(t *testing.T) {
	fr, _, _, _ := readyFam(t)
	socks := &fakeSockets{}
	fr.svc.setSockets(socks)
	ctx := context.Background()
	adminID := fr.svc.adminPersonID(ctx)
	pa, pb := fr.person(RoleChild, sidA), fr.person(RoleChild, sidB)

	// The PC says Ayu is signed in: "di PC" for her, not for Budi.
	raw, _ := json.Marshal(SnapshotArgs{AsOf: fr.now.Load(), Children: []SnapshotChild{
		{Sid: sidA, Name: "Ayu", Active: true, LinkMode: "required"},
		{Sid: sidB, Name: "Budi", Active: false, LinkMode: "required"},
	}})
	if _, err := fr.svc.handleSnapshotOp(ctx, "pc1", raw); err != nil {
		t.Fatal(err)
	}
	if got := lastAtPC(t, fr, adminID); !hasPerson(got, pa) || hasPerson(got, pb) {
		t.Fatalf("snapshot: %v", got)
	}

	// Budi opens the chat window on the PC: the socket counts at once, with no new snapshot.
	socks.open.Store(pb)
	fr.svc.onSocket(chat.Principal{PersonID: pb, Role: RoleChild, Method: methodPCSes}, true)
	if got := lastAtPC(t, fr, adminID); !hasPerson(got, pa) || !hasPerson(got, pb) {
		t.Fatalf("pc window: %v", got)
	}
	// A phone socket changes nothing (no frame).
	n := len(fr.hub.personFrames(adminID))
	fr.svc.onSocket(chat.Principal{PersonID: pb, Role: RoleChild, Method: "device"}, true)
	if len(fr.hub.personFrames(adminID)) != n {
		t.Fatal("a phone socket must not send an atpc frame")
	}

	// The PC goes off: the old snapshot is stale and Ayu is no longer "di PC"; Budi's window is gone too.
	socks.open.Store(0)
	fr.tun.online.Store(false)
	fr.svc.BroadcastSnapshot(ctx, false)
	if got := lastAtPC(t, fr, adminID); len(got) != 0 {
		t.Fatalf("pc off: %v", got)
	}
	// Only the admin ever gets it: the children's frames carry no atpc.
	for _, pid := range []int64{pa, pb} {
		for _, f := range fr.hub.personFrames(pid) {
			if m, ok := f.(map[string]any); ok && m["t"] == frameAtPC {
				t.Fatalf("a child got the atpc frame: %v", m)
			}
		}
	}
}
