-- Round 6 F: "Suara pesan" of a PC session. The chat page tells the server; chat.notice then says whether the card may sound.
-- A table of its own (not a column) so that re-running this file after a rewind is harmless.
CREATE TABLE IF NOT EXISTS chat_sound_pref (person_id INTEGER PRIMARY KEY, msg_sound INTEGER NOT NULL DEFAULT 1);
