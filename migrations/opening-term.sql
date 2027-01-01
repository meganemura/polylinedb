-- Apply once after role-mission.sql. Existing openings stay unclassified.
ALTER TABLE staffing_jobs ADD COLUMN term TEXT CHECK(term IN ('short','long'));
ALTER TABLE board_members ADD COLUMN opening_id INTEGER REFERENCES staffing_jobs(id);
