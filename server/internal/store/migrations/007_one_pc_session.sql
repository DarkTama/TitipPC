-- Round 2 G: one active PC chat session per (pc_id, child_sid). Every reopen of
-- Chat on the PC used to add a device row. Keep the newest active kind='pc'
-- device of each pair and revoke the rest; their push rows go with them.
DELETE FROM chat_push WHERE credential_id IN (
  SELECT d.device_id FROM devices d
  WHERE d.kind='pc' AND d.status='active' AND EXISTS (
    SELECT 1 FROM devices n
    WHERE n.kind='pc' AND n.status='active' AND n.pc_id=d.pc_id AND n.child_sid=d.child_sid
      AND (n.created_at>d.created_at OR (n.created_at=d.created_at AND n.device_id>d.device_id))));
UPDATE devices SET status='revoked', revoked_at=strftime('%s','now')
WHERE kind='pc' AND status='active' AND EXISTS (
  SELECT 1 FROM devices n
  WHERE n.kind='pc' AND n.status='active' AND n.pc_id=devices.pc_id AND n.child_sid=devices.child_sid
    AND (n.created_at>devices.created_at OR (n.created_at=devices.created_at AND n.device_id>devices.device_id)));
