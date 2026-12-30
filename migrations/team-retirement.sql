-- Apply after room-projects.sql. Keep the original room membership for message history.
CREATE TABLE agent_retirements (
  token TEXT PRIMARY KEY NOT NULL, project TEXT NOT NULL, agent INTEGER NOT NULL,
  manager INTEGER NOT NULL, reason TEXT NOT NULL, successor TEXT, ended INTEGER NOT NULL,
  task TEXT, blocker TEXT, topic TEXT, memberships TEXT NOT NULL,
  returned INTEGER, returned_by TEXT,
  FOREIGN KEY(project,agent) REFERENCES agent_tags(project,id),
  FOREIGN KEY(project,manager) REFERENCES agent_tags(project,id)
);

CREATE UNIQUE INDEX one_retirement ON agent_retirements(agent) WHERE returned IS NULL;

CREATE VIEW retired_agents AS SELECT * FROM agent_retirements WHERE returned IS NULL;

CREATE TABLE closed_roles (
  token TEXT PRIMARY KEY NOT NULL, project TEXT NOT NULL, role TEXT NOT NULL,
  parent TEXT NOT NULL, purpose TEXT NOT NULL, mission TEXT,
  reason TEXT NOT NULL CHECK(length(trim(reason))>0),
  manager INTEGER NOT NULL, manager_role TEXT NOT NULL,
  actor TEXT NOT NULL, session_id TEXT NOT NULL, closed INTEGER NOT NULL,
  FOREIGN KEY(project,manager) REFERENCES agent_tags(project,id),
  FOREIGN KEY(project,actor,session_id) REFERENCES agent_sessions(project,actor,session_id)
);
