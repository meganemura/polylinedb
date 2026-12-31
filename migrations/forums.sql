-- Forums keep submissions out of the ordinary comment, search and activity feeds.
CREATE TABLE forums (
  issue_id TEXT PRIMARY KEY NOT NULL REFERENCES issues(id),
  project TEXT NOT NULL,
  moderator INTEGER NOT NULL, moderator_actor TEXT NOT NULL, moderator_session TEXT NOT NULL,
  first_due INTEGER NOT NULL,
  second_due INTEGER NOT NULL CHECK(second_due>first_due),
  conclusion TEXT,
  action_issue TEXT REFERENCES issues(id),
  assignee INTEGER,
  changed INTEGER CHECK(changed IN (0,1)),
  FOREIGN KEY(project,moderator) REFERENCES agent_tags(project,id),
  FOREIGN KEY(project,assignee) REFERENCES agent_tags(project,id)
);

CREATE INDEX forums_by_project ON forums(project,second_due);

CREATE TABLE forum_seats (
  issue_id TEXT NOT NULL REFERENCES forums(issue_id),
  agent INTEGER NOT NULL REFERENCES agent_tags(id),
  actor TEXT NOT NULL,
  session_id TEXT NOT NULL,
  role TEXT, model TEXT,
  draft TEXT, premise_version INTEGER, premise TEXT,
  PRIMARY KEY(issue_id,agent),
  UNIQUE(issue_id,actor,session_id)
);

CREATE TABLE forum_entries (
  id INTEGER PRIMARY KEY,
  issue_id TEXT NOT NULL,
  agent INTEGER NOT NULL,
  round INTEGER NOT NULL CHECK(round IN (1,2)),
  body TEXT NOT NULL,
  premise_version INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(issue_id,agent,round),
  FOREIGN KEY(issue_id,agent) REFERENCES forum_seats(issue_id,agent)
);

CREATE TRIGGER forum_comment_guard BEFORE INSERT ON comments
WHEN EXISTS(SELECT 1 FROM forums WHERE issue_id=NEW.issue_id)
BEGIN
  SELECT RAISE(ABORT,'forum_required');
END;

-- Derive absence from fixed deadlines and immutable posts, even if no one polls.
CREATE VIEW forum_rounds AS
SELECT f.*,
  CASE WHEN conclusion IS NOT NULL THEN 0
    WHEN first_due>unixepoch('subsec')*1000 AND EXISTS(
      SELECT 1 FROM forum_seats s WHERE s.issue_id=f.issue_id AND NOT EXISTS(
        SELECT 1 FROM forum_entries e WHERE e.issue_id=s.issue_id AND e.agent=s.agent AND e.round=1)) THEN 1
    WHEN second_due>unixepoch('subsec')*1000 AND EXISTS(
      SELECT 1 FROM forum_entries p WHERE p.issue_id=f.issue_id AND p.round=1 AND NOT EXISTS(
        SELECT 1 FROM forum_entries e WHERE e.issue_id=p.issue_id AND e.agent=p.agent AND e.round=2)) THEN 2
    ELSE 0 END AS round
FROM forums f;
