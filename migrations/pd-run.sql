CREATE TABLE staffing_jobs (
  id INTEGER PRIMARY KEY, project TEXT NOT NULL, role TEXT NOT NULL, parent TEXT,
  kind TEXT NOT NULL CHECK(kind IN ('role','opening')), purpose TEXT NOT NULL,
  priority TEXT NOT NULL CHECK(priority IN ('high','normal','low')),
  proposer INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'pending'
    CHECK(state IN ('pending','open','filled','rejected','retired')),
  decision TEXT UNIQUE, reviewer TEXT,
  FOREIGN KEY(project,proposer) REFERENCES agent_tags(project,id)
);
CREATE UNIQUE INDEX staffing_pending ON staffing_jobs(project,role) WHERE state IN ('pending','open');
CREATE TABLE hiring_grants (
  project TEXT NOT NULL, role TEXT NOT NULL, joined INTEGER NOT NULL,
  PRIMARY KEY(project,role), FOREIGN KEY(joined) REFERENCES board_members(joined) ON DELETE CASCADE
);
CREATE TABLE team_moves (
  token TEXT PRIMARY KEY, project TEXT NOT NULL, source TEXT NOT NULL, destination TEXT NOT NULL,
  member TEXT, reason TEXT NOT NULL, manager INTEGER NOT NULL, moved INTEGER NOT NULL
);
CREATE VIEW current_managers AS
  SELECT m.project,m.role,m.actor,m.session_id,m.joined,m.agent,g.joined IS NOT NULL AS hiring
  FROM board_members m JOIN board_leads l ON l.project=m.project AND l.role=m.role AND l.leader=m.agent
  LEFT JOIN hiring_grants g ON g.project=m.project AND g.role=m.role AND g.joined=m.joined;
