ALTER TABLE users ADD COLUMN email TEXT;
ALTER TABLE users ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1));
CREATE TABLE public_deliveries (
 id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), occasion TEXT NOT NULL,
 occurrence_year INTEGER NOT NULL, occurrence_date TEXT NOT NULL, days_before INTEGER NOT NULL,
 due_at TEXT NOT NULL, next_attempt_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
 attempts INTEGER NOT NULL DEFAULT 0, first_attempt_at TEXT, lease_until TEXT, lease_token TEXT,
 idempotency_key TEXT NOT NULL UNIQUE, recipient TEXT NOT NULL, last_error TEXT, sent_at TEXT,
 UNIQUE(user_id,occasion,occurrence_year,days_before)
);
CREATE INDEX public_deliveries_due_idx ON public_deliveries(status,next_attempt_at);
