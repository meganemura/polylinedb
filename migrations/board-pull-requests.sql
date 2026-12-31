-- Apply once after agent-rooms.sql. Keep the role at registration across personnel changes.
CREATE TABLE board_pulls (
  project TEXT NOT NULL,
  repository TEXT NOT NULL,
  number INTEGER NOT NULL CHECK(number>0),
  agent INTEGER NOT NULL,
  registered_name TEXT NOT NULL,
  role TEXT NOT NULL,
  registered_at INTEGER NOT NULL,
  state TEXT CHECK(state IN ('draft','open','merged','closed')),
  checked_at INTEGER,
  next_check INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(project,repository,number),
  FOREIGN KEY(project,agent) REFERENCES agent_tags(project,id)
);
CREATE INDEX board_pulls_agent ON board_pulls(project,agent,state);
CREATE INDEX board_pulls_role ON board_pulls(project,role,state);
CREATE INDEX board_pulls_due ON board_pulls(next_check,repository);
