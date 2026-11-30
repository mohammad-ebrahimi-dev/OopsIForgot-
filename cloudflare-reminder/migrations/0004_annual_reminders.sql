UPDATE events SET annual=1, reminders_enabled=1 WHERE annual<>1 OR reminders_enabled<>1;
CREATE TRIGGER events_annual_reminders_insert AFTER INSERT ON events WHEN NEW.annual<>1 OR NEW.reminders_enabled<>1 BEGIN
  UPDATE events SET annual=1, reminders_enabled=1 WHERE id=NEW.id;
END;
