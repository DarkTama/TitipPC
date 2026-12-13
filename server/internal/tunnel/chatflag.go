package tunnel

import "net/http"

// chatTarget is where "/" sends a visitor. The query string is kept, because
// a push click arrives as /?conv=<id>.
func chatTarget(r *http.Request, to string) string {
	if q := r.URL.RawQuery; q != "" {
		return to + "?" + q
	}
	return to
}

// wantsChat is true when "/" carries a push click (?conv=<id> or ?tab=<name>): that visitor
// asked for a conversation, so the dashboard must not take it over.
func wantsChat(r *http.Request) bool {
	q := r.URL.Query()
	return q.Get("conv") != "" || q.Get("tab") != ""
}
