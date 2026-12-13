package tunnel

import (
	"net/http"
	"testing"

	"github.com/darktama/parentalcontrol/server/internal/app"
)

// "/" does not look at the chat switch. The dashboard (/admin) is the admin's home while the PC is
// online; a linked child's home is the app (/chat), where chat off just hides the Chat tab.
func TestRootGoesToTheDashboardForAdminAndTheAppForLinkedChild(t *testing.T) {
	e := newEnv(t, nil)
	e.pairPC()
	pc := &fakePC{ws: e.connect()}
	pc.serve(t, okRes)

	cases := []struct {
		name string
		id   app.Identity
		path string
		want string
	}{
		{"anon", app.Identity{Role: RoleAnon}, "/", "/v/unlinked.html"},
		{"admin, PC online", app.Identity{Role: RoleAdmin}, "/", "/admin"},
		{"phone child", app.Identity{Role: RoleChild, ChildSid: "S-1", DeviceID: "d1"}, "/", "/chat"},
		{"pc session", app.Identity{Role: RoleChild, ChildSid: "S-1", DeviceID: "pc1"}, "/", "/chat"},
		{"child without sid", app.Identity{Role: RoleChild}, "/", "/v/unlinked.html"},
		{"push click keeps the query", app.Identity{Role: RoleChild, ChildSid: "S-1", DeviceID: "d1"}, "/?conv=42", "/chat?conv=42"},
		{"admin push click to a conversation", app.Identity{Role: RoleAdmin}, "/?conv=7", "/chat?conv=7"},
		{"admin push click to a tab", app.Identity{Role: RoleAdmin}, "/?tab=fam", "/chat?tab=fam"},
	}
	for _, c := range cases {
		id := c.id
		Identify = func(*http.Request) app.Identity { return id }
		r, _ := e.get(c.path, nil)
		if r.StatusCode != 302 || r.Header.Get("Location") != c.want {
			t.Fatalf("%s: %d %s, want 302 %s", c.name, r.StatusCode, r.Header.Get("Location"), c.want)
		}
	}
	if n := len(pc.seen()); n != 0 {
		t.Fatalf("/ must not be forwarded, pc saw %d", n)
	}
}

func TestRequestPageIsTheWaktuTab(t *testing.T) {
	e := newEnv(t, nil)
	e.pairPC()
	pc := &fakePC{ws: e.connect()}
	pc.serve(t, okRes)
	Identify = func(*http.Request) app.Identity {
		return app.Identity{Role: RoleChild, ChildSid: "S-1", DeviceID: "d1"}
	}

	if r, _ := e.get("/request", nil); r.StatusCode != 302 || r.Header.Get("Location") != "/chat#/fam" {
		t.Fatalf("/request: %d %s", r.StatusCode, r.Header.Get("Location"))
	}
	before := len(pc.seen())
	if r, _ := e.get("/api/request/state", nil); r.StatusCode != 200 {
		t.Fatalf("API route must keep forwarding: %d", r.StatusCode)
	}
	if len(pc.seen()) != before+1 {
		t.Fatal("API call did not reach the PC")
	}

	// An unlinked visitor still lands on the unlinked page.
	Identify = func(*http.Request) app.Identity { return app.Identity{Role: RoleAnon} }
	if r, _ := e.get("/request", nil); r.Header.Get("Location") != "/v/unlinked.html" {
		t.Fatalf("anon on /request: %s", r.Header.Get("Location"))
	}
	// And an admin on /request still goes to the PC dashboard.
	Identify = asAdmin
	if r, _ := e.get("/request", nil); r.Header.Get("Location") != "/admin" {
		t.Fatalf("admin on /request: %s", r.Header.Get("Location"))
	}
}

func TestAdminNeverSeesChildPickerAndChildNeverGetsAdminRoutes(t *testing.T) {
	e := newEnv(t, nil)
	e.pairPC()
	pc := &fakePC{ws: e.connect()}
	pc.serve(t, okRes)

	Identify = asAdmin
	if r, _ := e.get("/request", nil); r.Header.Get("Location") != "/admin" {
		t.Fatalf("admin on /request: %d %s", r.StatusCode, r.Header.Get("Location"))
	}
	if r, _ := e.get("/api/request/state", nil); r.StatusCode != 403 {
		t.Fatalf("admin on the child API: %d", r.StatusCode)
	}

	Identify = func(*http.Request) app.Identity {
		return app.Identity{Role: RoleChild, ChildSid: "S-1", DeviceID: "d1"}
	}
	before := len(pc.seen())
	if r, _ := e.get("/admin", nil); r.StatusCode != 302 || r.Header.Get("Location") != "/v/login.html?next=%2Fadmin" {
		t.Fatalf("child on /admin: %d %s", r.StatusCode, r.Header.Get("Location"))
	}
	if r, _ := e.get("/api/admin/dashboard", nil); r.StatusCode != 401 {
		t.Fatalf("child on the admin API: %d", r.StatusCode)
	}
	if len(pc.seen()) != before {
		t.Fatal("an admin route reached the PC for a child")
	}
}

// With the PC off the dashboard cannot answer, so an admin lands in the app and can still chat.
func TestRootSendsAnAdminToTheAppWhileThePCIsOff(t *testing.T) {
	e := newEnv(t, nil)
	e.pairPC() // paired but never connected: offline
	cases := []struct {
		name string
		id   app.Identity
		want string
	}{
		{"admin, PC offline", app.Identity{Role: RoleAdmin}, "/chat"},
		{"linked child, PC offline", app.Identity{Role: RoleChild, ChildSid: "S-1", DeviceID: "d1"}, "/chat"},
		{"anon, PC offline", app.Identity{Role: RoleAnon}, "/v/unlinked.html"},
	}
	for _, c := range cases {
		id := c.id
		Identify = func(*http.Request) app.Identity { return id }
		r, _ := e.get("/", nil)
		if r.StatusCode != 302 || r.Header.Get("Location") != c.want {
			t.Fatalf("%s: %d %s, want 302 %s", c.name, r.StatusCode, r.Header.Get("Location"), c.want)
		}
	}
	// /request is the dashboard for an admin even now; the offline page takes it from there.
	Identify = asAdmin
	if r, _ := e.get("/request", nil); r.StatusCode != 302 || r.Header.Get("Location") != "/admin" {
		t.Fatalf("admin /request offline: %d %s", r.StatusCode, r.Header.Get("Location"))
	}
}
