-- r8: events the PC has to write into its activity list (a manual history clear). A row stays until the PC has
-- taken it, so a PC that was off (or too old to know the event) gets it later, once. No message content.
CREATE TABLE IF NOT EXISTS fam_pc_event (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  op TEXT NOT NULL,
  args TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
