-- Apply after role-mission.sql. Each existing board keeps its original storage key.
CREATE TABLE room_projects (
  project TEXT PRIMARY KEY NOT NULL,
  current_name TEXT NOT NULL UNIQUE
);

-- A duplicate current name means two independent boards. Resolve before migrating.
INSERT INTO room_projects(project,current_name)
SELECT DISTINCT a.project,coalesce(m.moved_to,a.project)
FROM agent_tags a LEFT JOIN project_moves m ON m.project=a.project;

CREATE TABLE room_renames (
  project TEXT NOT NULL, actor TEXT NOT NULL, session_id TEXT NOT NULL,
  previous_name TEXT NOT NULL, current_name TEXT NOT NULL,
  PRIMARY KEY(project,actor,session_id),
  FOREIGN KEY(project,actor,session_id) REFERENCES agent_sessions(project,actor,session_id)
);

INSERT INTO room_renames
SELECT s.project,s.actor,s.session_id,s.project,p.current_name
FROM agent_sessions s JOIN room_projects p USING(project)
WHERE s.project<>p.current_name;

-- project_rename removes a destination link before inserting its new source.
-- Remember which board owns that spelling even during the gap in the batch.
CREATE TABLE room_names (
  name TEXT PRIMARY KEY NOT NULL,
  project TEXT NOT NULL REFERENCES room_projects(project)
);

INSERT INTO room_names
SELECT m.project,p.project FROM project_moves m JOIN room_projects p ON p.current_name=m.moved_to;

CREATE TRIGGER room_project_reserved BEFORE INSERT ON project_moves
WHEN EXISTS(SELECT 1 FROM room_names n JOIN room_projects p USING(project)
  WHERE n.name=NEW.moved_to AND n.name<>p.current_name AND p.current_name<>NEW.project) BEGIN
  SELECT RAISE(ABORT,'room_project_reserved');
END;

-- A registration racing a rename must retry instead of opening a second board.
CREATE TRIGGER room_project_registration BEFORE INSERT ON agent_sessions BEGIN
  SELECT RAISE(ABORT,'room_project_changed')
    WHERE NOT EXISTS(SELECT 1 FROM room_projects WHERE project=NEW.project)
      AND (EXISTS(SELECT 1 FROM project_moves WHERE project=NEW.project)
        OR EXISTS(SELECT 1 FROM room_projects WHERE current_name=NEW.project));
  INSERT INTO room_projects(project,current_name) VALUES(NEW.project,NEW.project)
    ON CONFLICT(project) DO NOTHING;
  INSERT INTO room_names(name,project)
    SELECT project,NEW.project FROM project_moves WHERE moved_to=NEW.project
    ON CONFLICT(name) DO NOTHING;
END;

-- project_rename inserts the link in the same transaction as the records move.
CREATE TRIGGER room_project_move AFTER INSERT ON project_moves BEGIN
  SELECT RAISE(ABORT,'room_project_collision')
    WHERE EXISTS(SELECT 1 FROM room_projects WHERE current_name=NEW.project)
      AND EXISTS(SELECT 1 FROM room_projects WHERE current_name=NEW.moved_to);
  INSERT INTO room_renames(project,actor,session_id,previous_name,current_name)
    SELECT s.project,s.actor,s.session_id,NEW.project,NEW.moved_to
    FROM agent_sessions s JOIN room_projects p USING(project)
    WHERE p.current_name=NEW.project
    ON CONFLICT(project,actor,session_id) DO UPDATE SET current_name=excluded.current_name;
  UPDATE room_projects SET current_name=NEW.moved_to WHERE current_name=NEW.project;
  -- Include every earlier alias of a record-only project joining an existing board.
  INSERT INTO room_names(name,project)
    SELECT m.project,p.project FROM project_moves m JOIN room_projects p ON p.current_name=m.moved_to
    WHERE m.moved_to=NEW.moved_to
    ON CONFLICT(name) DO NOTHING;
END;
