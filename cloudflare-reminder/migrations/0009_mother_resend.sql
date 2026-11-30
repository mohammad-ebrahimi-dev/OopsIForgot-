CREATE TABLE IF NOT EXISTS mother_resend_jobs (id TEXT PRIMARY KEY, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS mother_resend_deliveries (
 id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), occasion TEXT NOT NULL,
 occurrence_year INTEGER NOT NULL, occurrence_date TEXT NOT NULL, days_before INTEGER NOT NULL,
 due_at TEXT NOT NULL, next_attempt_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
 attempts INTEGER NOT NULL DEFAULT 0, first_attempt_at TEXT, lease_until TEXT, lease_token TEXT,
 idempotency_key TEXT NOT NULL UNIQUE, recipient TEXT NOT NULL, last_error TEXT, sent_at TEXT, payload_html TEXT,
 UNIQUE(user_id,occasion,occurrence_year,days_before)
);
CREATE INDEX IF NOT EXISTS mother_resend_due_idx ON mother_resend_deliveries(status,next_attempt_at);
CREATE TABLE IF NOT EXISTS mother_resend_lock (id INTEGER PRIMARY KEY CHECK(id=1), token TEXT NOT NULL, lease_until TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS mother_resend_snapshot AFTER INSERT ON mother_resend_jobs WHEN NEW.id='mother-1448-2026-11-30-on-day-resend-1' BEGIN
 INSERT INTO mother_resend_deliveries(user_id,occasion,occurrence_year,occurrence_date,days_before,due_at,next_attempt_at,idempotency_key,recipient)
 SELECT id,'mother',1448,'2026-11-30',0,NEW.created_at,NEW.created_at,'public-resend-mother-1448-2026-11-30-on-day-1-' || id,email
 FROM users WHERE is_active=1 AND email IS NOT NULL AND length(trim(email))>0;
END;
