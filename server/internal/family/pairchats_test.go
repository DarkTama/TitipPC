package family

import (
	"encoding/json"
	"net/url"
	"strconv"
	"strings"
	"testing"

	"github.com/darktama/parentalcontrol/server/internal/chat"
	"github.com/darktama/parentalcontrol/server/internal/push"
)

const sidC = "S-1-5-21-1-2-3-1003"

// pairOf is the private direct chat of two children; 0 when there is none.
func (fr *famRig) pairOf(a, b string) int64 {
	var conv int64
	fr.db.QueryRow(`SELECT c.id FROM chat_conv c WHERE c.kind='direct'
		AND EXISTS (SELECT 1 FROM chat_member WHERE conv_id=c.id AND person_id=?)
		AND EXISTS (SELECT 1 FROM chat_member WHERE conv_id=c.id AND person_id=?)`,
		fr.person(RoleChild, a), fr.person(RoleChild, b)).Scan(&conv)
	return conv
}

func (fr *famRig) modeOf(conv, person int64) string {
	var mode string
	fr.db.QueryRow(`SELECT mode FROM chat_member WHERE conv_id=? AND person_id=?`, conv, person).Scan(&mode)
	return mode
}

type meView struct {
	Convs []struct {
		ID      int64  `json:"id"`
		Kind    string `json:"kind"`
		Unread  int    `json:"unread"`
		Members []struct {
			PersonID int64  `json:"personId"`
			Role     string `json:"role"`
			Mode     string `json:"mode"`
		} `json:"members"`
	} `json:"convs"`
}

func (fr *famRig) me(c cred) meView {
	fr.t.Helper()
	w := fr.do(c, "GET", "/api/chat/me", "")
	if w.Code != 200 {
		fr.t.Fatalf("me: %d %s", w.Code, w.Body.String())
	}
	var v meView
	if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil {
		fr.t.Fatal(err)
	}
	return v
}

func TestPairChatsExistForEveryPairAndTheAdminOnlyObserves(t *testing.T) {
	fr, _, _, _ := readyFam(t)
	adminID := fr.person(RoleAdmin, "")
	pair := fr.pairOf(sidA, sidB)
	if pair == 0 {
		t.Fatal("no private chat between the two children")
	}
	if got := fr.modeOf(pair, adminID); got != chat.ModeObserver {
		t.Fatalf("the admin is %q in the pair chat, want observer (the OnConversationCreated hook)", got)
	}
	if fr.modeOf(pair, fr.person(RoleChild, sidA)) != chat.ModeParticipant || fr.modeOf(pair, fr.person(RoleChild, sidB)) != chat.ModeParticipant {
		t.Fatal("both children must be participants")
	}
	// The admin's own direct chats keep the admin as a participant.
	if got := fr.modeOf(fr.directOf(sidA), adminID); got != chat.ModeParticipant {
		t.Fatalf("admin chat mode %q", got)
	}

	// A third child who comes later gets a chat with every existing child on the next sync.
	fr.exec(`INSERT INTO children(pc_id, sid, name) VALUES('pc1',?,?)`, sidC, "Cici")
	fr.hello()
	for _, other := range []string{sidA, sidB} {
		c := fr.pairOf(sidC, other)
		if c == 0 {
			t.Fatalf("no chat between the new child and %s", other)
		}
		if fr.modeOf(c, adminID) != chat.ModeObserver {
			t.Fatalf("admin in the new chat with %s: %q", other, fr.modeOf(c, adminID))
		}
	}
	if n := fr.count(`SELECT COUNT(*) FROM chat_conv WHERE kind='direct'`); n != 6 { // 3 with the admin, 3 pairs
		t.Fatalf("%d direct chats", n)
	}
	fr.hello() // idempotent
	if n := fr.count(`SELECT COUNT(*) FROM chat_conv WHERE kind='direct'`); n != 6 {
		t.Fatalf("a second sync made %d direct chats", n)
	}
}

func TestAdminReadsButCannotPostInAPairChat(t *testing.T) {
	fr, adm, a, b := readyFam(t)
	pair := fr.pairOf(sidA, sidB)
	fr.sendText(a, pair, "pair-msg-0001", "Kak, PR sudah?", "text")

	if w := fr.do(adm, "POST", "/api/chat/msgs", `{"conv":`+itoa(pair)+`,"clientId":"adm-pair-0001","kind":"text","body":"halo"}`); w.Code == 200 {
		t.Fatalf("the admin posted in a chat they only observe: %s", w.Body.String())
	}
	if n := fr.count(`SELECT COUNT(*) FROM chat_msg WHERE conv_id=?`, pair); n != 1 {
		t.Fatalf("%d messages in the pair chat", n)
	}
	if w := fr.do(adm, "GET", "/api/chat/msgs?conv="+itoa(pair), ""); w.Code != 200 || !contains(w.Body.String(), "Kak, PR sudah?") {
		t.Fatalf("the admin cannot read the pair chat: %d", w.Code)
	}
	if w := fr.do(b, "GET", "/api/chat/msgs?conv="+itoa(pair), ""); w.Code != 200 || !contains(w.Body.String(), "Kak, PR sudah?") {
		t.Fatalf("the other child cannot read it: %d", w.Code)
	}
	// Children never learn the admin reads along: no admin among the members they receive; the admin sees everyone.
	adminID := fr.person(RoleAdmin, "")
	for _, c := range fr.me(b).Convs {
		if c.ID != pair {
			continue
		}
		for _, m := range c.Members {
			if m.PersonID == adminID || m.Mode == chat.ModeObserver {
				t.Fatalf("a child sees the observing admin among the members: %+v", m)
			}
		}
		if len(c.Members) != 2 {
			t.Fatalf("a child sees %d members of their private chat", len(c.Members))
		}
	}
	seen := false
	for _, c := range fr.me(adm).Convs {
		if c.ID == pair {
			seen = true
			if len(c.Members) != 3 {
				t.Fatalf("the admin sees %d members", len(c.Members))
			}
			if c.Unread != 0 {
				t.Fatalf("an observed chat raised the admin's unread count: %d", c.Unread)
			}
		}
	}
	if !seen {
		t.Fatal("the admin's list lacks the pair chat")
	}
	// The family group still lists the admin for the children: they are in it for real.
	for _, c := range fr.me(b).Convs {
		if c.Kind == "group" {
			found := false
			for _, m := range c.Members {
				found = found || m.PersonID == adminID
			}
			if !found {
				t.Fatal("the admin vanished from the family group")
			}
		}
	}
}

func TestObserverGetsNoPushAndNoPCNoticeForAPairChat(t *testing.T) {
	fr, _, a, b := readyFam(t)
	pair := fr.pairOf(sidA, sidB)
	adminID := fr.person(RoleAdmin, "")
	fr.noQuiet(sidA)
	fr.noQuiet(sidB)
	fr.device("pc-b", sidB, KindPC, "active", fr.now.Load()+3600)
	// A PC session that belongs to the admin person must not get a notice either.
	fr.exec(`INSERT INTO devices(device_id, pc_id, child_sid, key_hash, name, status, created_at, kind, expires_at, person_id)
		VALUES('pc-admin','pc1',?,?,?,?,?,?,?,?)`, sidA, "hash-admin", "pc-admin", "active", fr.now.Load(), KindPC, fr.now.Load()+3600, adminID)

	svc, err := push.New(push.Options{DB: fr.db, AllowEndpoint: func(*url.URL) bool { return true }})
	if err != nil {
		t.Fatal(err)
	}
	n := fr.core.EnablePush(svc)

	fr.sendText(a, pair, "pair-push-0001", "Kak, main yuk", "text")
	got := fr.waitNotices(1)
	settle()
	got = fr.noticeNotifies()
	if len(got) != 1 || got[0].Sid != sidB {
		t.Fatalf("notices %+v: only the other child's PC may get one", got)
	}
	// Push: an urgent flag skips the 10 s folding window, so the recipients show at once.
	n.HandleMessage(chat.Message{ID: 9001, ConvID: pair, SenderID: fr.person(RoleChild, sidA), Kind: "text", Body: "penting", Payload: json.RawMessage(`{"urgent":true}`)})
	if fr.pusher.countFor(fr.person(RoleChild, sidB)) == 0 {
		t.Fatal("the other child got no push")
	}
	if c := fr.pusher.countFor(adminID); c != 0 {
		t.Fatalf("the admin got %d push(es) for a chat they only observe", c)
	}
	_ = b
}

func TestAChildWhoLeavesClosesTheirPairChatsLikeTheirAdminChat(t *testing.T) {
	fr, adm, a, b := readyFam(t)
	pair := fr.pairOf(sidA, sidB)
	fr.sendText(b, pair, "pair-old-0001", "dulu", "text")
	fr.children(sidA) // Budi is no longer on the PC
	fr.hello()
	bID := fr.person(RoleChild, sidB)
	if n := fr.count(`SELECT COUNT(*) FROM chat_member WHERE person_id=? AND closed_at IS NULL`, bID); n != 0 {
		t.Fatalf("the child who left still has %d open chats", n)
	}
	if w := fr.do(b, "POST", "/api/chat/msgs", `{"conv":`+itoa(pair)+`,"clientId":"pair-gone-0001","kind":"text","body":"masih ada?"}`); w.Code == 200 {
		t.Fatal("a child who left posted in a pair chat")
	}
	// The chat history stays for the child who is still there, and for the admin.
	for name, c := range map[string]cred{"admin": adm, "other child": a} {
		if w := fr.do(c, "GET", "/api/chat/msgs?conv="+itoa(pair), ""); w.Code != 200 || !contains(w.Body.String(), "dulu") {
			t.Fatalf("%s cannot read the closed chat: %d", name, w.Code)
		}
	}
	// He comes back: the chat opens again.
	fr.children(sidA, sidB)
	fr.hello()
	if n := fr.count(`SELECT COUNT(*) FROM chat_member WHERE person_id=? AND closed_at IS NOT NULL`, bID); n != 0 {
		t.Fatalf("%d chats stayed closed after he came back", n)
	}
}

func itoa(n int64) string         { return strconv.FormatInt(n, 10) }
func contains(s, sub string) bool { return strings.Contains(s, sub) }
