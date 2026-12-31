-- Apply after team-retirement.sql. Store only the color and outline pair.
CREATE TABLE agent_faces (
  agent INTEGER PRIMARY KEY REFERENCES agent_tags(id) ON DELETE CASCADE,
  slot INTEGER CHECK(slot BETWEEN 0 AND 35)
);

-- Mirror faceSlots for the initial roster. Registered names are ASCII.
-- Prefer an unused pair, then a retired agent's pair, then the legacy final candidate.
CREATE TRIGGER assign_face AFTER INSERT ON agent_faces WHEN NEW.slot IS NULL BEGIN
  UPDATE agent_faces SET slot=(
    WITH RECURSIVE
    hash(name,i,h) AS (
      SELECT name,1,0 FROM agent_tags WHERE id=NEW.agent
      UNION ALL SELECT name,i+1,(31*h+unicode(substr(name,i,1))) & 4294967295
        FROM hash WHERE i<=length(name)
    ),
    n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<35),
    candidates(i,pair) AS (
      SELECT n.i,6*(((h >> 8)+n.i)%6)+(h+n.i/6)%6
      FROM n JOIN hash ON hash.i>length(name)
    ),
    occupied AS (
      SELECT f.slot,count(*) AS uses,count(*) FILTER(WHERE r.agent IS NULL) AS active
      FROM agent_faces f JOIN agent_tags a ON a.id=f.agent
      LEFT JOIN retired_agents r ON r.agent=a.id
      WHERE a.project=(SELECT project FROM agent_tags WHERE id=NEW.agent) AND f.slot IS NOT NULL
      GROUP BY f.slot
    )
    SELECT pair FROM candidates LEFT JOIN occupied ON slot=pair
    ORDER BY CASE WHEN active>0 THEN 2 WHEN uses>0 THEN 1 ELSE 0 END,
      CASE WHEN active>0 THEN -i ELSE i END LIMIT 1
  ) WHERE agent=NEW.agent;
END;

INSERT INTO agent_faces(agent) SELECT id FROM agent_tags
WHERE NOT EXISTS (SELECT 1 FROM retired_agents WHERE agent=id) ORDER BY id;

CREATE TRIGGER register_face AFTER INSERT ON agent_tags BEGIN
  INSERT INTO agent_faces(agent) VALUES(NEW.id);
END;

-- Only a returning member may need a new pair. Never move an active teammate.
CREATE TRIGGER return_face AFTER UPDATE OF returned ON agent_retirements
WHEN OLD.returned IS NULL AND NEW.returned IS NOT NULL BEGIN
  DELETE FROM agent_faces WHERE agent=NEW.agent AND slot IN (
    SELECT f.slot FROM agent_faces f JOIN agent_tags a ON a.id=f.agent
    WHERE a.project=NEW.project AND f.agent<>NEW.agent
      AND NOT EXISTS (SELECT 1 FROM retired_agents WHERE agent=f.agent)
  );
  INSERT INTO agent_faces(agent) SELECT NEW.agent WHERE NOT EXISTS (
    SELECT 1 FROM agent_faces WHERE agent=NEW.agent
  );
END;
