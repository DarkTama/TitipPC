-- Round 5 C: a PC session no longer uses web push (the PC shows chat.notice cards in the corner of the screen).
-- Delete every push subscription that belongs to a PC session device.
DELETE FROM chat_push WHERE credential_id IN (SELECT device_id FROM devices WHERE kind='pc');
