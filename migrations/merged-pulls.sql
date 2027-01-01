-- Apply after board-pull-requests.sql and room-projects.sql.
CREATE TABLE merged_pull_schedule (
  project TEXT PRIMARY KEY, next_scan INTEGER NOT NULL
);

CREATE TABLE merged_pull_scans (
  project TEXT PRIMARY KEY, checked_at INTEGER NOT NULL, repositories TEXT NOT NULL
);

CREATE TABLE merged_pulls (
  project TEXT NOT NULL, repository TEXT NOT NULL, number INTEGER NOT NULL,
  merged_at INTEGER NOT NULL, head TEXT NOT NULL, branch TEXT NOT NULL,
  PRIMARY KEY(project,repository,number)
);
