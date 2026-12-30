-- Worker-only aggregate. Store no caller, project, argument or individual timestamp.
CREATE TABLE hidden_tool_usage (
  day TEXT NOT NULL,
  tool TEXT NOT NULL,
  calls INTEGER NOT NULL CHECK(calls > 0),
  PRIMARY KEY(day,tool)
);
