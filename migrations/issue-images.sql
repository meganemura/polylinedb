-- Optional hosted metadata only. Image bytes remain in a private R2 bucket.
CREATE TABLE IF NOT EXISTS issue_images (
  id TEXT PRIMARY KEY NOT NULL,
  issue_id TEXT NOT NULL REFERENCES issues(id),
  comment_id TEXT REFERENCES comments(id),
  mime TEXT NOT NULL CHECK(mime IN ('image/png','image/svg+xml')),
  size INTEGER NOT NULL CHECK(size BETWEEN 1 AND 2097152),
  sha256 TEXT NOT NULL CHECK(length(sha256)=64),
  actor TEXT NOT NULL,
  reserved_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  ready_at INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS issue_images_by_issue ON issue_images(issue_id,ready_at,id);
