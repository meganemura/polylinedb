-- Apply after agent-rooms.sql. Older starts cannot be inferred from deadlines.
CREATE TABLE IF NOT EXISTS room_first_starts (
  message INTEGER NOT NULL, reader INTEGER NOT NULL, started_at INTEGER NOT NULL,
  PRIMARY KEY(message,reader),
  FOREIGN KEY(message,reader) REFERENCES room_delivery(message,reader) ON DELETE CASCADE
);

CREATE TRIGGER IF NOT EXISTS room_first_start AFTER UPDATE OF state ON room_delivery
WHEN OLD.state='delivered' AND NEW.state='started' AND NEW.addressed=1
BEGIN
  INSERT INTO room_first_starts(message,reader,started_at)
    VALUES(NEW.message,NEW.reader,CAST(unixepoch('subsec')*1000 AS INTEGER))
    ON CONFLICT(message,reader) DO NOTHING;
END;
