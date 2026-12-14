package chat

import (
	"encoding/json"
	"sync"
	"time"
)

// Presence ("online" and "terakhir dilihat"). A person is online while at least one of their sockets is
// open and its page reported visible (the same focus frame "seen" uses). The moment they go offline is
// kept as last_seen_at: in memory at once, in SQLite at most once a minute per person, so a socket that
// flaps does not hammer the database. A presence frame goes to the people who share a conversation with
// the person and may see them (see presenceViewers); the member list of /api/chat/me and of the ready
// frame carries the same facts for the people on screen.

const (
	framePresence      = "presence"
	presenceWriteEvery = time.Minute
)

type presenceFrame struct {
	T          string `json:"t"`
	PersonID   int64  `json:"personId"`
	Online     bool   `json:"online"`
	LastSeenAt int64  `json:"lastSeenAt"`
}

type presenceState struct {
	online   bool
	lastSeen int64 // unix seconds, 0 = never seen
	wrote    int64 // unix seconds of the last SQLite write
	dirty    bool  // lastSeen is newer than what SQLite holds
	timer    *time.Timer
}

type presenceBook struct {
	mu sync.Mutex
	st map[int64]*presenceState
}

func newPresenceBook() *presenceBook { return &presenceBook{st: map[int64]*presenceState{}} }

// state returns the person's state, loading last_seen_at from SQLite the first time. Caller holds b.mu.
func (h *Hub) presenceState(id int64) *presenceState {
	s := h.pres.st[id]
	if s == nil {
		s = &presenceState{}
		_ = h.core.env.DB.QueryRow(`SELECT last_seen_at FROM chat_last_seen WHERE person_id=?`, id).Scan(&s.lastSeen)
		s.wrote = s.lastSeen
		h.pres.st[id] = s
	}
	return s
}

// PresenceOf reports whether the person is online now and when they were last seen (0: never).
func (h *Hub) PresenceOf(personID int64) (online bool, lastSeen int64) {
	online = h.HasVisibleSocket(personID)
	h.pres.mu.Lock()
	defer h.pres.mu.Unlock()
	return online, h.presenceState(personID).lastSeen
}

// refreshPresence compares the person's sockets with what was last announced and, on a change,
// updates last_seen_at and tells the people who may see them.
func (h *Hub) refreshPresence(personID int64) {
	if personID <= 0 {
		return
	}
	online := h.HasVisibleSocket(personID)
	h.pres.mu.Lock()
	s := h.presenceState(personID)
	if s.online == online {
		h.pres.mu.Unlock()
		return
	}
	s.online = online
	if !online {
		now := h.now().Unix()
		s.lastSeen = now
		s.dirty = true
		h.flushLastSeenLocked(personID, s, now)
	}
	frame := presenceFrame{T: framePresence, PersonID: personID, Online: online, LastSeenAt: s.lastSeen}
	h.pres.mu.Unlock()

	data, err := json.Marshal(frame)
	if err != nil {
		return
	}
	for _, cl := range h.clientsForPeople(h.presenceViewers(personID)) {
		cl.pushBytes(data)
	}
}

// flushLastSeenLocked writes last_seen_at when the last write is a minute old, else schedules it for then.
func (h *Hub) flushLastSeenLocked(id int64, s *presenceState, now int64) {
	wait := presenceWriteEvery - time.Duration(now-s.wrote)*time.Second
	if wait <= 0 {
		h.writeLastSeen(id, s, now)
		return
	}
	if s.timer == nil {
		s.timer = time.AfterFunc(wait, func() {
			h.pres.mu.Lock()
			defer h.pres.mu.Unlock()
			s.timer = nil
			if s.dirty {
				h.writeLastSeen(id, s, h.now().Unix())
			}
		})
	}
}

func (h *Hub) writeLastSeen(id int64, s *presenceState, now int64) {
	if _, err := h.core.env.DB.Exec(`INSERT INTO chat_last_seen(person_id, last_seen_at) VALUES(?,?)
		ON CONFLICT(person_id) DO UPDATE SET last_seen_at=excluded.last_seen_at`, id, s.lastSeen); err == nil {
		s.dirty = false
		s.wrote = now
	}
}

// presenceViewers are the people who may learn this person's presence: everyone who shares a conversation
// with them, except that a person who only observes a conversation (the admin reading a chat between
// children) is not shown to the others of it. The admin sees everyone.
func (h *Hub) presenceViewers(personID int64) []int64 {
	rows, err := h.core.env.DB.Query(`SELECT DISTINCT v.person_id FROM chat_member t
		JOIN chat_member v ON v.conv_id=t.conv_id AND v.person_id<>t.person_id
		JOIN chat_person vp ON vp.id=v.person_id AND vp.disabled_at IS NULL
		WHERE t.person_id=? AND (t.mode<>?  OR vp.role='admin')`, personID, ModeObserver)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var out []int64
	for rows.Next() {
		var id int64
		if rows.Scan(&id) == nil {
			out = append(out, id)
		}
	}
	return out
}
