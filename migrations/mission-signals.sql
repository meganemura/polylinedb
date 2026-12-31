CREATE TABLE mission_signals (
  id INTEGER PRIMARY KEY, project TEXT NOT NULL, role TEXT NOT NULL,
  leader INTEGER NOT NULL, membership INTEGER NOT NULL, mission TEXT NOT NULL,
  signal TEXT NOT NULL CHECK(signal IN ('blue','yellow','red')),
  progress TEXT NOT NULL, evidence TEXT NOT NULL, need TEXT, reported INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX latest_signal ON mission_signals(project,role,active,id DESC);

CREATE TRIGGER retire_signal BEFORE DELETE ON board_roles BEGIN
  UPDATE mission_signals SET active=0 WHERE project=OLD.project AND role=OLD.role AND active=1;
END;

CREATE TRIGGER reset_signal AFTER UPDATE OF mission,selected ON board_roles
WHEN NEW.mission IS NOT OLD.mission OR NEW.selected IS NOT OLD.selected BEGIN
  UPDATE mission_signals SET active=0 WHERE project=OLD.project AND role=OLD.role AND active=1
    AND (NEW.mission IS NOT OLD.mission OR leader IS NOT (
      SELECT leader FROM board_leads WHERE project=NEW.project AND role=NEW.role));
END;

CREATE TRIGGER leave_signal BEFORE DELETE ON board_members BEGIN
  UPDATE mission_signals SET active=0 WHERE project=OLD.project AND role=OLD.role AND membership=OLD.joined AND active=1;
END;
