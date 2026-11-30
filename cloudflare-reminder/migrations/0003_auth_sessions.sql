CREATE TABLE auth_sessions (session_id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at TEXT NOT NULL);
CREATE INDEX auth_sessions_expiry_idx ON auth_sessions(expires_at);
