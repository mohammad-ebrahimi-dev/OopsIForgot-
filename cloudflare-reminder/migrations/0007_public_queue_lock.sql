CREATE TABLE public_queue_lock (id INTEGER PRIMARY KEY CHECK(id=1), token TEXT NOT NULL, lease_until TEXT NOT NULL);
UPDATE public_deliveries SET due_at=strftime('%Y-%m-%dT%H:%M:%fZ',due_at,'+8 hours','+55 minutes'), next_attempt_at=strftime('%Y-%m-%dT%H:%M:%fZ',next_attempt_at,'+8 hours','+55 minutes') WHERE status='pending' AND first_attempt_at IS NULL;
