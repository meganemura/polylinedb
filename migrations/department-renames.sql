-- Apply after metrics.sql and all room migrations. Keep former names reserved.
CREATE TABLE department_renames (
  id INTEGER PRIMARY KEY, project TEXT NOT NULL, current_project TEXT NOT NULL,
  department INTEGER NOT NULL REFERENCES departments(id),
  old_name TEXT NOT NULL, new_name TEXT NOT NULL, actor TEXT NOT NULL,
  agent TEXT NOT NULL, changed INTEGER NOT NULL, owner_words TEXT, approved_at INTEGER,
  UNIQUE(project,old_name)
);

CREATE TRIGGER reserve_department_names BEFORE INSERT ON staffing_jobs
WHEN NEW.kind='role' AND EXISTS (SELECT 1 FROM department_renames
  WHERE project=NEW.project AND old_name=NEW.role COLLATE NOCASE)
BEGIN
  SELECT RAISE(IGNORE);
END;

-- The board has circular foreign keys. Move every reference within one statement.
CREATE TRIGGER rename_department AFTER INSERT ON department_renames BEGIN
  UPDATE board_roles SET role=NEW.new_name WHERE project=NEW.project AND role=NEW.old_name;
  UPDATE board_roles SET parent=NEW.new_name WHERE project=NEW.project AND parent=NEW.old_name;
  UPDATE board_members SET role=NEW.new_name WHERE project=NEW.project AND role=NEW.old_name;
  UPDATE role_practices SET role=NEW.new_name WHERE project=NEW.project AND role=NEW.old_name;
  UPDATE hiring_grants SET role=NEW.new_name WHERE project=NEW.project AND role=NEW.old_name;
  UPDATE staffing_jobs SET role=NEW.new_name WHERE project=NEW.project AND role=NEW.old_name;
  UPDATE agent_reliefs SET role=NEW.new_name WHERE project=NEW.project AND role=NEW.old_name;
  UPDATE board_launches SET role=NEW.new_name WHERE project=NEW.project AND role=NEW.old_name;
  UPDATE board_pulls SET role=NEW.new_name WHERE project=NEW.project AND role=NEW.old_name;
  UPDATE mission_signals SET role=NEW.new_name WHERE project=NEW.project AND role=NEW.old_name;
  UPDATE agent_tags SET role=NEW.new_name WHERE project=NEW.project AND role=NEW.old_name;
  UPDATE staffing_jobs SET parent=NEW.new_name WHERE project=NEW.project AND parent=NEW.old_name;
  UPDATE room_messages SET topic='mission-review:'||NEW.new_name
    WHERE project=NEW.project AND topic='mission-review:'||NEW.old_name;
  UPDATE memories SET title='Role handoff: '||NEW.new_name, version=version+1,
    updated_at=strftime('%Y-%m-%dT%H:%M:%fZ',NEW.changed/1000.0,'unixepoch'),updated_by=NEW.actor
    WHERE project=NEW.current_project AND title='Role handoff: '||NEW.old_name;
END;
