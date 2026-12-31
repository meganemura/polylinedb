-- Stable room keys and numeric identities survive both project and member renames.
CREATE TABLE agent_aliases (
  project TEXT NOT NULL, name TEXT NOT NULL, agent INTEGER NOT NULL,
  destination TEXT NOT NULL, changed_at INTEGER NOT NULL,
  PRIMARY KEY(project,name),
  FOREIGN KEY(project,agent) REFERENCES agent_tags(project,id)
);

CREATE INDEX agent_alias_history ON agent_aliases(agent,changed_at);

-- Keep the old name reserved even if an older Worker is temporarily restored.
CREATE TRIGGER reserved_agent_name BEFORE INSERT ON agent_tags
WHEN EXISTS(SELECT 1 FROM agent_aliases WHERE project=NEW.project AND name=NEW.name)
BEGIN
  SELECT RAISE(ABORT,'reserved_agent_name');
END;

CREATE TRIGGER record_agent_rename AFTER UPDATE OF name ON agent_tags
WHEN OLD.name<>NEW.name
BEGIN
  INSERT INTO agent_aliases(project,name,agent,destination,changed_at)
    VALUES(OLD.project,OLD.name,OLD.id,NEW.name,unixepoch());
  UPDATE agent_sessions SET name=NEW.name WHERE project=OLD.project AND name=OLD.name;
END;
