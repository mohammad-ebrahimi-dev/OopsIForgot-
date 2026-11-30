CREATE TABLE admin_alerts (alert_key TEXT PRIMARY KEY, last_alert_at TEXT NOT NULL);
CREATE INDEX admin_alerts_last_alert_at_idx ON admin_alerts(last_alert_at);
