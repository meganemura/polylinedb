-- Apply once after metrics.sql. Missing data stays distinct from a measured zero.
ALTER TABLE metric_values ADD COLUMN causes TEXT CHECK(causes IS NULL OR json_type(causes)='array');
ALTER TABLE metrics ADD COLUMN tree TEXT CHECK(tree IS NULL OR json_type(tree)='object');

-- A classification may arrive after the measurement, even after an automatic import.
CREATE TABLE metric_explanations (
  measurement INTEGER PRIMARY KEY REFERENCES metric_values(id),
  causes TEXT NOT NULL CHECK(json_type(causes)='array'),
  evidence TEXT NOT NULL, recorder TEXT NOT NULL, created INTEGER NOT NULL
);
