-- Apply after agent-rooms.sql, before deploying the practice reader.
CREATE TABLE role_practices (
  project TEXT NOT NULL,
  role TEXT NOT NULL,
  scope TEXT NOT NULL CHECK(scope IN ('project','department','role')),
  slot INTEGER NOT NULL CHECK(slot BETWEEN 1 AND 7),
  practice TEXT NOT NULL,
  source TEXT NOT NULL,
  decided_on TEXT NOT NULL,
  revision TEXT NOT NULL UNIQUE,
  PRIMARY KEY(project,role,scope,slot),
  FOREIGN KEY(project,role) REFERENCES board_roles(project,role) ON DELETE CASCADE
);
