CREATE TABLE agent_tags (
  id INTEGER PRIMARY KEY, project TEXT NOT NULL, name TEXT NOT NULL,
  task TEXT, blocker TEXT, topic TEXT, role TEXT, goal TEXT, next_check INTEGER,
  kind TEXT NOT NULL DEFAULT 'unknown' CHECK(length(kind) BETWEEN 1 AND 64 AND instr(kind,char(0))=0 AND kind GLOB '[a-z0-9]*' AND kind NOT GLOB '*[^a-z0-9._-]*'),
  status TEXT, last_check INTEGER, UNIQUE(project,name), UNIQUE(project,id)
);
CREATE TABLE agent_sessions (
  project TEXT NOT NULL, actor TEXT NOT NULL, session_id TEXT NOT NULL, name TEXT NOT NULL,
  PRIMARY KEY(project,actor,session_id),
  FOREIGN KEY(project,name) REFERENCES agent_tags(project,name) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE room_members (
  project TEXT NOT NULL, room TEXT NOT NULL, agent INTEGER NOT NULL,
  PRIMARY KEY(project,room,agent),
  FOREIGN KEY(project,agent) REFERENCES agent_tags(project,id)
);
CREATE TABLE room_messages (
  id INTEGER PRIMARY KEY, project TEXT NOT NULL, room TEXT NOT NULL,
  topic TEXT, reply_to INTEGER, kind TEXT NOT NULL CHECK(kind IN ('notice','request')),
  send_key TEXT NOT NULL UNIQUE, writer INTEGER NOT NULL, body TEXT NOT NULL, sent_at INTEGER NOT NULL,
  urgency TEXT NOT NULL CHECK(urgency IN ('now','break')),
  UNIQUE(project,room,id),
  FOREIGN KEY(project,room,reply_to) REFERENCES room_messages(project,room,id),
  FOREIGN KEY(project,room,writer) REFERENCES room_members(project,room,agent)
);
CREATE TABLE room_delivery (
  project TEXT NOT NULL, room TEXT NOT NULL, message INTEGER NOT NULL,
  reader INTEGER NOT NULL, addressed INTEGER NOT NULL, read_at INTEGER,
  state TEXT CHECK(state IN ('delivered','started','done','declined')), expected INTEGER,
  PRIMARY KEY(message,reader),
  FOREIGN KEY(project,room,message) REFERENCES room_messages(project,room,id),
  FOREIGN KEY(project,room,reader) REFERENCES room_members(project,room,agent)
);
CREATE INDEX room_unread ON room_delivery(reader,addressed,message) WHERE read_at IS NULL;
CREATE INDEX room_sent ON room_messages(writer,id);
CREATE TABLE board_settings (project TEXT PRIMARY KEY, language TEXT NOT NULL);
CREATE TABLE board_roles (
  project TEXT NOT NULL, role TEXT NOT NULL, parent TEXT, purpose TEXT NOT NULL, selected INTEGER,
  PRIMARY KEY(project,role),
  FOREIGN KEY(project,parent) REFERENCES board_roles(project,role),
  FOREIGN KEY(project,role,selected) REFERENCES board_members(project,role,agent)
);
CREATE UNIQUE INDEX board_root ON board_roles(project) WHERE parent IS NULL;
CREATE TABLE board_members (
  joined INTEGER PRIMARY KEY, project TEXT NOT NULL, role TEXT NOT NULL, agent INTEGER NOT NULL,
  actor TEXT NOT NULL, session_id TEXT NOT NULL,
  UNIQUE(project,role,agent),
  FOREIGN KEY(project,role) REFERENCES board_roles(project,role),
  FOREIGN KEY(project,agent) REFERENCES agent_tags(project,id),
  FOREIGN KEY(project,actor,session_id) REFERENCES agent_sessions(project,actor,session_id)
);
CREATE VIEW board_leads AS
  SELECT r.project,r.role,r.parent,r.purpose,coalesce(r.selected,
    (SELECT m.agent FROM board_members m WHERE m.project=r.project AND m.role=r.role ORDER BY joined LIMIT 1)
  ) AS leader FROM board_roles r;
CREATE INDEX board_topics ON room_messages(project,topic,id);
