package family

import (
	"context"

	"github.com/darktama/parentalcontrol/server/internal/chat"
)

// "Di PC" (admin only). The admin sees "di PC" next to a child who is at the computer right now. Two facts
// say so, and either one is enough:
//   - the child's chat window on the PC is open: a live chat socket that signed in with a PC session.
//     This is exact and immediate, and the PC being off closes it.
//   - the PC's own snapshot says the child is signed in (Active), while the PC is online. The snapshot
//     is pushed by the PC every minute or so, so it covers a child who is on the PC without the chat open.
// A snapshot of a PC that went offline is stale and never counts.
//
// The result goes to the admin as the frame {t:"atpc", persons:[personId...]} and in the ready meta
// ("atPc"). Nobody else gets it: a child must not learn where another child is.

const (
	frameAtPC   = "atpc"
	methodPCSes = "pc_session"
)

// socketBook is the part of the chat hub that knows how a person's sockets signed in.
type socketBook interface {
	HasSocket(personID int64, method string) bool
}

func (f *familyService) setSockets(s socketBook) {
	f.hubMu.Lock()
	f.sockets = s
	f.hubMu.Unlock()
}

// atPCPersons is the chat person ids of the children who are at the PC now.
func (f *familyService) atPCPersons(ctx context.Context) []int64 {
	out := []int64{}
	active := map[string]bool{}
	if f.pcOnline() {
		if snap, found, err := f.latestSnapshot(ctx); err == nil && found {
			for _, c := range snap.Children {
				if c.Active {
					active[c.Sid] = true
				}
			}
		}
	}
	f.hubMu.RLock()
	sockets := f.sockets
	f.hubMu.RUnlock()
	type kid struct {
		id  int64
		sid string
	}
	var kids []kid
	rows, err := f.d.DB.QueryContext(ctx, `SELECT id, COALESCE(ref,'') FROM chat_person WHERE role=? AND disabled_at IS NULL ORDER BY id`, RoleChild)
	if err != nil {
		return out
	}
	for rows.Next() {
		var k kid
		if rows.Scan(&k.id, &k.sid) == nil {
			kids = append(kids, k)
		}
	}
	rows.Close() // the database has one connection: release it before anything else reads
	for _, k := range kids {
		if active[k.sid] || (sockets != nil && sockets.HasSocket(k.id, methodPCSes)) {
			out = append(out, k.id)
		}
	}
	return out
}

// sendAtPC tells the admin who is at the PC. Called whenever one of the facts may have changed.
func (f *familyService) sendAtPC(ctx context.Context) {
	h := f.getHub()
	if h == nil {
		return
	}
	if adminID := f.adminPersonID(ctx); adminID > 0 {
		h.ToPerson(adminID, map[string]any{"t": frameAtPC, "persons": f.atPCPersons(ctx)})
	}
}

// onSocket follows the chat hub: a PC chat window opening or closing changes who is at the PC.
func (f *familyService) onSocket(p chat.Principal, open bool) {
	if p.Method == methodPCSes {
		f.sendAtPC(context.Background())
	}
}
