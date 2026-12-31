-- Apply once after agent-rooms.sql. Existing sessions have no self-report.
ALTER TABLE agent_sessions ADD COLUMN model TEXT;
ALTER TABLE agent_sessions ADD COLUMN effort TEXT;
ALTER TABLE agent_sessions ADD COLUMN reported_at INTEGER;
CREATE INDEX agent_reports ON agent_sessions(project,name,reported_at DESC);
