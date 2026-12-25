-- Semester history for GPA courses.
-- archived_at IS NULL  -> course is in the current semester
-- archived_at NOT NULL -> course belongs to a finished semester (shown under History)
--
-- The backend adds this column automatically (src/utils/gpaHistory.js), so running
-- this file by hand is optional.
ALTER TABLE gpa_courses ADD COLUMN archived_at TIMESTAMP NULL DEFAULT NULL;
