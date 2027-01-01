-- Apply after pd-run.sql, board-launches.sql and every other board file. Each
-- department gets a number that its name, its parent and the end of its role do
-- not change, so metrics, values and tickets outlive a reorganization.
CREATE TABLE departments (
  id INTEGER PRIMARY KEY, project TEXT NOT NULL, name TEXT NOT NULL,
  parent INTEGER REFERENCES departments(id), opened INTEGER NOT NULL,
  closed INTEGER, successor INTEGER REFERENCES departments(id)
);

CREATE UNIQUE INDEX open_department ON departments(project,name) WHERE closed IS NULL;

CREATE TABLE metrics (
  id INTEGER PRIMARY KEY, project TEXT NOT NULL, name TEXT NOT NULL, confirms TEXT NOT NULL,
  unit TEXT NOT NULL, direction TEXT NOT NULL CHECK(direction IN ('up','down')),
  stale_days INTEGER NOT NULL DEFAULT 7 CHECK(stale_days>0), created INTEGER NOT NULL,
  UNIQUE(project,name)
);

CREATE TABLE metric_methods (
  metric INTEGER NOT NULL REFERENCES metrics(id), version INTEGER NOT NULL,
  method TEXT NOT NULL, recorder TEXT NOT NULL, created INTEGER NOT NULL,
  PRIMARY KEY(metric,version)
) WITHOUT ROWID;

CREATE TABLE metric_links (
  id INTEGER PRIMARY KEY, metric INTEGER NOT NULL REFERENCES metrics(id),
  department INTEGER NOT NULL REFERENCES departments(id),
  kind TEXT NOT NULL CHECK(kind IN ('result','leading','guard')),
  pair INTEGER REFERENCES metrics(id) CHECK(pair IS NOT metric),
  opened INTEGER NOT NULL, reason TEXT NOT NULL, closed INTEGER, closing TEXT
);

CREATE UNIQUE INDEX open_metric_link ON metric_links(metric,department) WHERE closed IS NULL;

CREATE INDEX department_links ON metric_links(department,closed);

CREATE TABLE metric_targets (
  id INTEGER PRIMARY KEY, metric INTEGER NOT NULL REFERENCES metrics(id), subject TEXT NOT NULL DEFAULT '',
  value REAL, starts INTEGER NOT NULL, due INTEGER, words TEXT NOT NULL,
  approved INTEGER NOT NULL, recorder TEXT NOT NULL, created INTEGER NOT NULL
);

CREATE INDEX newest_target ON metric_targets(metric,subject,approved DESC,id DESC);

CREATE TABLE metric_values (
  id INTEGER PRIMARY KEY, metric INTEGER NOT NULL, version INTEGER NOT NULL, subject TEXT NOT NULL DEFAULT '',
  value REAL, numerator REAL, denominator REAL, measured INTEGER NOT NULL,
  revision TEXT NOT NULL DEFAULT '', tools TEXT NOT NULL DEFAULT '', options TEXT NOT NULL DEFAULT '',
  evidence TEXT NOT NULL, reason TEXT, recorder TEXT NOT NULL, created INTEGER NOT NULL,
  retracted INTEGER, retraction TEXT, retracted_by TEXT,
  FOREIGN KEY(metric,version) REFERENCES metric_methods(metric,version),
  CHECK(value IS NOT NULL OR reason IS NOT NULL),
  CHECK((retracted IS NULL)=(retraction IS NULL) AND (retracted IS NULL)=(retracted_by IS NULL))
);

CREATE UNIQUE INDEX one_measurement ON metric_values(metric,version,subject,measured,revision,tools,options) WHERE retracted IS NULL;

CREATE INDEX metric_history ON metric_values(metric,subject,measured,id);

CREATE TABLE issue_departments (
  issue TEXT PRIMARY KEY REFERENCES issues(id) ON DELETE CASCADE,
  department INTEGER REFERENCES departments(id), position INTEGER NOT NULL,
  changed_by TEXT NOT NULL, changed INTEGER NOT NULL
) WITHOUT ROWID;

CREATE INDEX department_issues ON issue_departments(department,position);

CREATE TABLE issue_department_changes (
  id INTEGER PRIMARY KEY, issue TEXT NOT NULL,
  old_department INTEGER, old_position INTEGER, department INTEGER, position INTEGER NOT NULL,
  changed_by TEXT NOT NULL, changed INTEGER NOT NULL
);

CREATE INDEX issue_department_history ON issue_department_changes(issue,id);

INSERT INTO departments(project,name,opened)
  SELECT project,role,CAST(unixepoch('subsec')*1000 AS INTEGER) FROM board_roles ORDER BY project,rowid;

UPDATE departments SET parent=(SELECT above.id FROM board_roles r JOIN departments above
  ON above.project=r.project AND above.name=r.parent WHERE r.project=departments.project AND r.role=departments.name);

CREATE TRIGGER open_department AFTER INSERT ON board_roles BEGIN
  INSERT INTO departments(project,name,parent,opened) VALUES (NEW.project,NEW.role,
    (SELECT id FROM departments WHERE project=NEW.project AND name=NEW.parent AND closed IS NULL),
    CAST(unixepoch('subsec')*1000 AS INTEGER));
END;

CREATE TRIGGER place_department AFTER UPDATE OF role,parent ON board_roles BEGIN
  UPDATE departments SET name=NEW.role,
    parent=(SELECT id FROM departments WHERE project=NEW.project AND name=NEW.parent AND closed IS NULL)
  WHERE project=OLD.project AND name=OLD.role AND closed IS NULL;
END;

CREATE TRIGGER close_department AFTER DELETE ON board_roles BEGIN
  UPDATE metric_links SET closed=CAST(unixepoch('subsec')*1000 AS INTEGER),closing='department_closed' WHERE closed IS NULL
    AND department=(SELECT id FROM departments WHERE project=OLD.project AND name=OLD.role AND closed IS NULL);
  UPDATE departments SET closed=CAST(unixepoch('subsec')*1000 AS INTEGER),successor=(
    SELECT d.id FROM team_moves m JOIN departments d ON d.project=m.project AND d.name=m.destination AND d.closed IS NULL
    WHERE m.project=OLD.project AND m.source=OLD.role AND m.member IS NULL AND m.moved>=departments.opened
    ORDER BY m.moved DESC LIMIT 1)
  WHERE project=OLD.project AND name=OLD.role AND closed IS NULL;
END;

CREATE TRIGGER first_department AFTER INSERT ON issue_departments BEGIN
  INSERT INTO issue_department_changes(issue,department,position,changed_by,changed)
    VALUES (NEW.issue,NEW.department,NEW.position,NEW.changed_by,NEW.changed);
END;

CREATE TRIGGER next_department AFTER UPDATE ON issue_departments
WHEN NEW.department IS NOT OLD.department OR NEW.position<>OLD.position BEGIN
  INSERT INTO issue_department_changes(issue,old_department,old_position,department,position,changed_by,changed)
    VALUES (NEW.issue,OLD.department,OLD.position,NEW.department,NEW.position,NEW.changed_by,NEW.changed);
END;

CREATE TRIGGER keep_measurement BEFORE UPDATE ON metric_values
WHEN OLD.retracted IS NOT NULL OR NEW.retracted IS NULL OR NEW.value IS NOT OLD.value
  OR NEW.metric<>OLD.metric OR NEW.version<>OLD.version OR NEW.subject<>OLD.subject OR NEW.measured<>OLD.measured BEGIN
  SELECT RAISE(ABORT,'measurement_kept');
END;
