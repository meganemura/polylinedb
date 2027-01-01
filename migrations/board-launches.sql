-- Apply after agent-relief.sql. One row is one press of a person on the board
-- that asks for a Claude. Only the board writes presses. An agent can take a
-- waiting one and report its end.
CREATE TABLE board_launches (
  id INTEGER PRIMARY KEY, project TEXT NOT NULL,
  operation TEXT NOT NULL CHECK(operation IN ('takeover','opening')),
  role TEXT NOT NULL, member INTEGER, joined INTEGER,
  job INTEGER REFERENCES staffing_jobs(id), successor TEXT NOT NULL,
  pressed_by TEXT NOT NULL, pressed_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('sending','waiting','unsent','taken','joined','failed')),
  url TEXT, actor TEXT, session_id TEXT, taken_at INTEGER, ended_at INTEGER, note TEXT,
  CHECK((operation='takeover')=(member IS NOT NULL)), CHECK((operation='opening')=(job IS NOT NULL)),
  FOREIGN KEY(project,member) REFERENCES agent_tags(project,id)
);
CREATE UNIQUE INDEX one_launch_member ON board_launches(member) WHERE state IN ('sending','waiting','taken');
CREATE UNIQUE INDEX one_launch_job ON board_launches(job) WHERE state IN ('sending','waiting','taken');
CREATE UNIQUE INDEX one_launch_name ON board_launches(project,successor) WHERE state IN ('sending','waiting','taken');
