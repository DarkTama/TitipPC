-- Round 7 I: "terakhir dilihat". The chat hub writes the moment a person went offline (at most once a minute per person).
-- A table of its own (not a column) so that re-running this file after a rewind is harmless.
CREATE TABLE IF NOT EXISTS chat_last_seen (person_id INTEGER PRIMARY KEY, last_seen_at INTEGER NOT NULL DEFAULT 0);
