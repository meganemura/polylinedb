-- Existing rooms only. Run all four statements in a single D1 batch.
-- Keep agent IDs and all referencing tables in place.
ALTER TABLE agent_tags ADD COLUMN host TEXT NOT NULL DEFAULT 'unknown' CHECK(length(host) BETWEEN 1 AND 64 AND instr(host,char(0))=0 AND host GLOB '[a-z0-9]*' AND host NOT GLOB '*[^a-z0-9._-]*');
UPDATE agent_tags SET host = kind;
ALTER TABLE agent_tags DROP COLUMN kind;
ALTER TABLE agent_tags RENAME COLUMN host TO kind;
