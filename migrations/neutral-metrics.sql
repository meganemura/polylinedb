-- Apply once after metrics.sql. The original CHECK requires up or down.
-- Ignore direction when observational is set. The up-only importer must skip these rows.
ALTER TABLE metrics ADD COLUMN observational INTEGER NOT NULL DEFAULT 0
  CHECK(observational=0 OR (observational=1 AND direction='down'));

-- Keep a rolled-back writer from setting a target even with the old form.
CREATE TRIGGER observational_target BEFORE INSERT ON metric_targets
WHEN (SELECT observational FROM metrics WHERE id=NEW.metric)=1 BEGIN
  SELECT RAISE(ABORT,'Observational metrics cannot have targets.');
END;
