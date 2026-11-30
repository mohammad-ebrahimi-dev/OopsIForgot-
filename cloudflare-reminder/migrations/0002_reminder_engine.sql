-- Preserve the original tables and copy all deliveries and attempts into v2.
CREATE TABLE event_keys (event_id INTEGER PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE, stable_id TEXT NOT NULL UNIQUE);
INSERT INTO event_keys(event_id,stable_id) SELECT id, lower(hex(randomblob(16))) FROM events;
CREATE TABLE reminder_deliveries_v2 (
 id INTEGER PRIMARY KEY, event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
 occurrence_date TEXT NOT NULL, occurrence_year INTEGER NOT NULL, days_before INTEGER NOT NULL,
 channel TEXT NOT NULL, due_at TEXT NOT NULL, next_attempt_at TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('pending','processing','sent','failed','blocked','cancelled','expired','uncertain')),
 attempts INTEGER NOT NULL DEFAULT 0, lease_until TEXT, lease_token TEXT, idempotency_key TEXT NOT NULL UNIQUE,
 first_attempt_at TEXT, payload_text TEXT, last_error TEXT, sent_at TEXT,
 UNIQUE(event_id,occurrence_date,days_before,channel)
);
CREATE INDEX deliveries_v2_due_idx ON reminder_deliveries_v2(status,next_attempt_at);
CREATE INDEX deliveries_v2_lease_idx ON reminder_deliveries_v2(status,lease_until);
-- Records the unscanned historical interval without pretending individual deliveries existed.
CREATE TABLE reminder_recovery_gaps (event_id INTEGER PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE, before_date TEXT NOT NULL, observed_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'history_not_scanned');
CREATE TABLE reminder_attempts_v2 (id INTEGER PRIMARY KEY, delivery_id INTEGER NOT NULL REFERENCES reminder_deliveries_v2(id) ON DELETE CASCADE, attempted_at TEXT NOT NULL, succeeded INTEGER NOT NULL, error_code TEXT);
INSERT INTO reminder_deliveries_v2(id,event_id,occurrence_date,occurrence_year,days_before,channel,due_at,next_attempt_at,status,attempts,lease_until,idempotency_key,first_attempt_at,last_error,sent_at)
 SELECT d.id,d.event_id,d.occurrence_date,d.occurrence_year,d.days_before,d.channel,d.due_at,d.next_attempt_at,
 CASE WHEN d.status='processing' THEN 'uncertain' ELSE d.status END,d.attempts,NULL,d.idempotency_key,
 CASE WHEN d.attempts>0 OR d.status='processing' THEN d.due_at ELSE NULL END,
 CASE WHEN d.status='processing' THEN 'migration_inflight' ELSE d.last_error END,d.sent_at FROM reminder_deliveries d;
INSERT INTO reminder_attempts_v2(id,delivery_id,attempted_at,succeeded,error_code) SELECT id,delivery_id,attempted_at,succeeded,error_code FROM reminder_attempts;
