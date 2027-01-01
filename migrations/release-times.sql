-- Optional, after merged-pulls.sql. Only the current scan is retained.
CREATE TABLE release_times (
  project TEXT PRIMARY KEY, checked_at INTEGER NOT NULL,
  published TEXT NOT NULL CHECK(json_valid(published) AND json_type(published)='object')
);
