-- Apply after room-projects.sql. Older Workers still write two board_settings columns.
CREATE TABLE board_timezones (
  project TEXT PRIMARY KEY NOT NULL REFERENCES room_projects(project),
  zone TEXT NOT NULL CHECK(length(zone) BETWEEN 1 AND 100)
);
