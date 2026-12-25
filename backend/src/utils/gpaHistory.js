/**
 * gpaHistory.js
 *
 * Semester history for the GPA module. A course with archived_at = NULL belongs to
 * the current semester; anything with a date is a finished semester (history).
 *
 * The archived_at column is added automatically the first time it is needed, so
 * existing databases (yours or your partner's) need no manual SQL. The same change
 * is in database/migrations/005_gpa_history.sql for reference.
 */
const db = require('../config/db');

let ready = null;

function ensureGpaHistory() {
  if (!ready) {
    ready = db.query('ALTER TABLE gpa_courses ADD COLUMN archived_at TIMESTAMP NULL DEFAULT NULL')
      .catch((e) => {
        if (e.code === 'ER_DUP_FIELDNAME') return;   // already there
        ready = null;                                 // try again next time
        throw e;
      });
  }
  return ready;
}

// Called by the portal sync with the portal's current semester label. When it differs
// from the semester the student's portal courses are in now, that semester is
// finished: every current course (portal and manual) moves into history under it.
async function archiveIfNewSemester(userId, portalSemester) {
  if (!portalSemester) return { archived: 0, previous: null };
  await ensureGpaHistory();

  const [[cur]] = await db.query(
    `SELECT semester FROM gpa_courses
      WHERE user_id = ? AND archived_at IS NULL AND source = 'portal' AND semester IS NOT NULL AND semester <> ''
      ORDER BY created_at DESC LIMIT 1`,
    [userId]
  );
  if (!cur || cur.semester === portalSemester) return { archived: 0, previous: null };

  // Manual courses without a semester label were taken alongside the old portal semester
  await db.query(
    `UPDATE gpa_courses SET semester = ?
      WHERE user_id = ? AND archived_at IS NULL AND (semester IS NULL OR semester = '')`,
    [cur.semester, userId]
  );
  const [r] = await db.query(
    `UPDATE gpa_courses SET archived_at = NOW()
      WHERE user_id = ? AND archived_at IS NULL AND semester <> ?`,
    [userId, portalSemester]
  );
  return { archived: r.affectedRows, previous: cur.semester };
}

module.exports = { ensureGpaHistory, archiveIfNewSemester };
