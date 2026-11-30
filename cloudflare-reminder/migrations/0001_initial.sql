PRAGMA foreign_keys = ON;
CREATE TABLE users (id INTEGER PRIMARY KEY, google_sub TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE people (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), name TEXT NOT NULL, UNIQUE(user_id, name));
CREATE TABLE events (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), person_id INTEGER REFERENCES people(id) ON DELETE SET NULL, title TEXT NOT NULL, event_date TEXT NOT NULL, description TEXT, category TEXT NOT NULL DEFAULT '', annual INTEGER NOT NULL DEFAULT 0, reminders_enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX events_user_idx ON events(user_id);
CREATE TABLE reminder_deliveries (id INTEGER PRIMARY KEY, event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE, occurrence_date TEXT NOT NULL, occurrence_year INTEGER NOT NULL, days_before INTEGER NOT NULL, channel TEXT NOT NULL, due_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','sent','failed')), attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT NOT NULL, lease_until TEXT, idempotency_key TEXT NOT NULL UNIQUE, last_error TEXT, sent_at TEXT, UNIQUE(event_id, occurrence_year, days_before, channel));
CREATE INDEX deliveries_due_idx ON reminder_deliveries(status, next_attempt_at);
CREATE TABLE reminder_attempts (id INTEGER PRIMARY KEY, delivery_id INTEGER NOT NULL REFERENCES reminder_deliveries(id) ON DELETE CASCADE, attempted_at TEXT NOT NULL, succeeded INTEGER NOT NULL, error_code TEXT);
CREATE TABLE app_settings (user_id INTEGER NOT NULL REFERENCES users(id), key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(user_id,key));
