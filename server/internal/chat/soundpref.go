package chat

import (
	"encoding/json"
	"net/http"
)

// "Suara pesan": the switch lives per device in the page (localStorage). A PC session also reports it here, so the
// Service can leave the card in the corner of the screen silent (the Agent has no access to the page's storage).

func init() {
	addRoutes(func(mux *http.ServeMux, c *Core) {
		mux.HandleFunc("POST /api/chat/sound", c.soundPref)
	})
}

// MessageSound reports whether the person wants chat messages to make a sound (default on).
func (c *Core) MessageSound(person int64) bool {
	var on int
	if err := c.env.DB.QueryRow(`SELECT msg_sound FROM chat_sound_pref WHERE person_id=?`, person).Scan(&on); err != nil {
		return true
	}
	return on != 0
}

func (c *Core) soundPref(w http.ResponseWriter, r *http.Request) {
	p, ok := c.env.Authenticate(r)
	if !ok || p.PersonID <= 0 {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	if p.NeedsPin {
		fail(w, http.StatusLocked, "pin_required")
		return
	}
	var in struct {
		On *bool `json:"on"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256)).Decode(&in); err != nil || in.On == nil {
		http.Error(w, "bad request", http.StatusBadRequest)
		return
	}
	v := 0
	if *in.On {
		v = 1
	}
	if _, err := c.env.DB.Exec(`INSERT INTO chat_sound_pref(person_id, msg_sound) VALUES(?,?)
		ON CONFLICT(person_id) DO UPDATE SET msg_sound=excluded.msg_sound`, p.PersonID, v); err != nil {
		http.Error(w, "error", http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
