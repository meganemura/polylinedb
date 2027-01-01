-- Apply once after metrics.sql. Missing data stays distinct from a measured zero.
ALTER TABLE metric_values ADD COLUMN causes TEXT CHECK(causes IS NULL OR json_type(causes)='array');
ALTER TABLE metrics ADD COLUMN tree TEXT CHECK(tree IS NULL OR json_type(tree)='object');
