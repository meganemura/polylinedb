-- Apply after role-practices.sql. These records never participate in live delivery.
CREATE TABLE archived_role_practices (
  revision TEXT PRIMARY KEY NOT NULL,
  project TEXT NOT NULL,
  role TEXT NOT NULL,
  scope TEXT NOT NULL,
  slot INTEGER NOT NULL,
  practice TEXT NOT NULL,
  source TEXT NOT NULL,
  decided_on TEXT NOT NULL,
  archived_at INTEGER NOT NULL
);

CREATE TRIGGER archive_role_practices BEFORE DELETE ON board_roles
BEGIN
  INSERT INTO archived_role_practices(revision,project,role,scope,slot,practice,source,decided_on,archived_at)
  SELECT revision,project,role,scope,slot,practice,source,decided_on,unixepoch()
  FROM role_practices WHERE project=OLD.project AND role=OLD.role;
END;
