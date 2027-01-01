-- Apply once after pd-run.sql. A notice is separate from the recipient's receipt.
CREATE TABLE standby_notices (
  message INTEGER NOT NULL, reader INTEGER NOT NULL, notified_at INTEGER NOT NULL,
  PRIMARY KEY(message,reader),
  FOREIGN KEY(message,reader) REFERENCES room_delivery(message,reader) ON DELETE CASCADE
);
