-- Apply after agent-aliases.sql. Keep the original role and the two agents
-- distinct. Deleting a membership invalidates offers even if its ID is reused.
CREATE TABLE agent_reliefs (
  id INTEGER PRIMARY KEY,
  project TEXT NOT NULL, role TEXT NOT NULL,
  member INTEGER NOT NULL, successor INTEGER NOT NULL, manager INTEGER NOT NULL,
  actor TEXT NOT NULL, session_id TEXT NOT NULL,
  joined INTEGER REFERENCES board_members(joined) ON DELETE SET NULL,
  reason TEXT NOT NULL, return_at INTEGER, offered_at INTEGER NOT NULL,
  accepted_join INTEGER REFERENCES board_members(joined) ON DELETE SET NULL,
  claim_ids TEXT,
  accepted_token TEXT UNIQUE REFERENCES agent_retirements(token),
  CHECK(member<>successor),
  FOREIGN KEY(project,member) REFERENCES agent_tags(project,id),
  FOREIGN KEY(project,successor) REFERENCES agent_tags(project,id),
  FOREIGN KEY(project,manager) REFERENCES agent_tags(project,id),
  FOREIGN KEY(project,actor,session_id) REFERENCES agent_sessions(project,actor,session_id)
);

CREATE UNIQUE INDEX one_relief_offer ON agent_reliefs(member) WHERE accepted_token IS NULL;
