-- Apply once after mission-signals.sql, before deploying the percentage fields.
-- Existing reports retain no estimate. The target describes what 100% means.
ALTER TABLE mission_signals ADD COLUMN target TEXT;
ALTER TABLE mission_signals ADD COLUMN percent INTEGER
  CHECK ((percent IS NULL AND target IS NULL) OR
    (typeof(percent)='integer' AND percent BETWEEN 0 AND 100 AND
     typeof(target)='text' AND length(trim(target)) BETWEEN 1 AND 160));
CREATE INDEX mission_estimates ON mission_signals(project,role,reported DESC,id DESC)
  WHERE percent IS NOT NULL;
