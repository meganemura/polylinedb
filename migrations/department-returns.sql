-- Apply after department-renames.sql. Preserve every event as its name becomes current again.
CREATE TABLE restored_department_names (
  id INTEGER PRIMARY KEY, project TEXT NOT NULL, current_project TEXT NOT NULL,
  department INTEGER NOT NULL REFERENCES departments(id),
  old_name TEXT NOT NULL, new_name TEXT NOT NULL, actor TEXT NOT NULL,
  agent TEXT NOT NULL, changed INTEGER NOT NULL, owner_words TEXT, approved_at INTEGER
);

-- The newly inserted event has a higher ID than the alias it retires.
-- Moving the alias frees its unique slot for the next rename of this department.
CREATE TRIGGER restore_department_name AFTER INSERT ON department_renames
BEGIN
  INSERT INTO restored_department_names SELECT * FROM department_renames
    WHERE project=NEW.project AND department=NEW.department AND old_name=NEW.new_name;
  DELETE FROM department_renames
    WHERE project=NEW.project AND department=NEW.department AND old_name=NEW.new_name;
END;

CREATE VIEW department_rename_history AS
  SELECT * FROM department_renames UNION ALL SELECT * FROM restored_department_names;
