/**
 * portalController.js
 *
 * Links a UniHub user to their student portal account and syncs portal data
 * (timetable, grades, assignments) into the app's own tables.
 *
 * Endpoints (all require app auth — see routes/portal.js):
 *   GET    /api/portal-link/status      – is this user linked to the portal?
 *   POST   /api/portal-link/connect     – { username, password } link the account
 *   POST   /api/portal-link/disconnect  – remove the link
 *   POST   /api/portal-link/sync        – pull portal data into the app
 *   POST   /api/portal-link/sync-assignments – background check for new assignments
 *
 * Requires the portal_links table and the `source` columns added by
 * backend/database/migrations/001_portal_link.sql.
 */

const jwt    = require('jsonwebtoken');
const db     = require('../config/db');
const portal = require('../utils/portalClient');
const { ensureGpaHistory, archiveIfNewSemester } = require('../utils/gpaHistory');

// Signed, short-lived links for opening course files in the phone's browser,
// which can't send the app's Authorization header.
const FILE_LINK_AUDIENCE = 'portal-file';
const FILE_LINK_TTL      = '30m';

// ── GET /status ───────────────────────────────────────────────────────────────
async function status(req, res) {
  try {
    const [[row]] = await db.query(
      'SELECT portal_username, connected_at FROM portal_links WHERE user_id = ?',
      [req.user.id]
    );
    return res.json({
      success: true,
      connected: !!row,
      portal_username: row?.portal_username || null,
      connected_at:    row?.connected_at || null,
      portal_url:      portal.PORTAL_URL,
    });
  } catch (err) {
    console.error('portal status error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
}

// ── POST /connect ─────────────────────────────────────────────────────────────
async function connect(req, res) {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ success: false, message: 'Portal ID and password are required' });
    }

    let login;
    try {
      login = await portal.portalLogin(username, password);
    } catch (e) {
      return res.status(401).json({ success: false, message: e.message || 'Invalid portal credentials' });
    }

    await db.query(
      `INSERT INTO portal_links (user_id, portal_username, portal_token, connected_at)
       VALUES (?, ?, ?, NOW())
       ON DUPLICATE KEY UPDATE
         portal_username = VALUES(portal_username),
         portal_token    = VALUES(portal_token),
         connected_at    = NOW()`,
      [req.user.id, login.student.student_id, login.token]
    );

    return res.json({
      success: true,
      message: 'Student portal connected',
      portal_student: login.student,
    });
  } catch (err) {
    console.error('portal connect error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
}

// ── POST /disconnect ──────────────────────────────────────────────────────────
async function disconnect(req, res) {
  try {
    await db.query('DELETE FROM portal_links WHERE user_id = ?', [req.user.id]);
    return res.json({ success: true, message: 'Student portal disconnected' });
  } catch (err) {
    console.error('portal disconnect error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
}

async function getStoredToken(userId) {
  const [[row]] = await db.query(
    'SELECT portal_token FROM portal_links WHERE user_id = ?',
    [userId]
  );
  return row?.portal_token || null;
}

// Assignments → tasks (upsert by moodle_id, like Moodle sync). The portal is the
// source of truth for synced tasks: drop any synced task (including old demo Moodle
// ones) that isn't in this sync, e.g. one the lecturer deleted. Manual tasks stay.
// Runs one at a time per student, so the background check and a manual sync
// can't both insert the same new assignment. Returns { count, added }.
const assignmentQueues = new Map();

function saveAssignments(userId, portalTasks) {
  const previous = assignmentQueues.get(userId) || Promise.resolve();
  const run = previous.catch(() => {}).then(() => writeAssignments(userId, portalTasks));
  assignmentQueues.set(userId, run);
  return run;
}

async function writeAssignments(userId, portalTasks) {
  const keepIds = portalTasks.map(a => `portal_${a.id}`);
  await db.query(
    `DELETE FROM tasks WHERE user_id = ? AND source = 'moodle'
       AND moodle_id NOT IN (?)`,
    [userId, keepIds.length ? keepIds : ['']]
  );

  const added = [];
  for (const a of portalTasks) {
    const moodleId = `portal_${a.id}`;
    const notes = [a.description, a.due_time && `Due at ${a.due_time}`, a.lecturer && `Posted by ${a.lecturer}`]
      .filter(Boolean).join('\n') || null;
    const [existing] = await db.query(
      'SELECT id FROM tasks WHERE user_id = ? AND moodle_id = ?',
      [userId, moodleId]
    );
    // Submitted on the portal → the task is done (it is never un-ticked here, so a
    // student's own tick on an unsubmitted task is kept).
    const submitted = a.submission ? 1 : 0;
    if (existing.length === 0) {
      await db.query(
        `INSERT INTO tasks
           (user_id, title, course, course_code, task_type, priority,
            due_date, notes, source, moodle_id, moodle_synced_at, is_done)
         VALUES (?, ?, ?, ?, 'assignment', 'Med', ?, ?, 'moodle', ?, NOW(), ?)`,
        [userId, a.title, a.course, a.course_code, a.due_date, notes, moodleId, submitted]
      );
      added.push({ title: a.title, course_code: a.course_code, due_date: a.due_date, due_time: a.due_time || null });
    } else {
      await db.query(
        `UPDATE tasks
           SET title=?, course=?, course_code=?, due_date=?, notes=?, moodle_synced_at=NOW(),
               is_done = GREATEST(is_done, ?)
         WHERE user_id=? AND moodle_id=?`,
        [a.title, a.course, a.course_code, a.due_date, notes, submitted, userId, moodleId]
      );
    }
  }
  return { count: portalTasks.length, added };
}

// ── POST /sync-assignments ────────────────────────────────────────────────────
// Light check the app runs in the background: assignments only, so new ones from
// a lecturer arrive without replacing the timetable and grades every time.
async function syncAssignments(req, res) {
  const userId = req.user.id;
  try {
    const token = await getStoredToken(userId);
    if (!token) return res.json({ success: true, connected: false, added: [] });

    let data;
    try {
      data = await portal.getAssignments(token);
    } catch (e) {
      if (e.code === 'PORTAL_AUTH') {
        return res.status(401).json({ success: false, needsConnect: true, message: 'Portal session expired' });
      }
      throw e;
    }

    const { count, added } = await saveAssignments(userId, data.assignments || []);
    return res.json({ success: true, connected: true, count, added });
  } catch (err) {
    console.error('portal sync-assignments error:', err);
    return res.status(500).json({ success: false, message: 'Assignment check failed' });
  }
}

// ── POST /sync ────────────────────────────────────────────────────────────────
// Pulls timetable, grades and assignments from the portal and upserts them into
// the app's tables, replacing any previously portal-sourced rows.
async function sync(req, res) {
  const userId = req.user.id;
  try {
    const token = await getStoredToken(userId);
    if (!token) {
      return res.status(400).json({ success: false, message: 'Portal not connected', needsConnect: true });
    }

    let timetable, grades, assignments;
    try {
      [timetable, grades, assignments] = await Promise.all([
        portal.getTimetable(token),
        portal.getGrades(token),
        portal.getAssignments(token),
      ]);
    } catch (e) {
      if (e.code === 'PORTAL_AUTH') {
        // Stored token no longer valid — force a reconnect.
        await db.query('DELETE FROM portal_links WHERE user_id = ?', [userId]);
        return res.status(401).json({
          success: false, needsConnect: true,
          message: 'Portal session expired — please reconnect your portal account',
        });
      }
      throw e;
    }

    const result = { timetable: 0, grades: 0, assignments: 0 };

    // ── Timetable → timetable_slots ──
    // The portal timetable replaces the whole timetable (earlier portal syncs and
    // PDF uploads alike), matching PDF upload, so only the latest import shows.
    // Skipped if the portal returned no classes, so a glitch can't wipe it.
    const portalSlots = timetable.slots || [];
    if (portalSlots.length) {
      await db.query('DELETE FROM timetable_slots WHERE user_id = ?', [userId]);
    }
    const slotRows = portalSlots.map((s, i) => [
      userId, s.course_name, s.course_code || null, s.day_of_week,
      s.start_time, s.end_time, s.venue || null, s.lecturer || null,
      s.slot_type || 'lecture', s.color_index ?? (i % 6), 'portal',
    ]);
    if (slotRows.length) {
      await db.query(
        `INSERT INTO timetable_slots
           (user_id, course_name, course_code, day_of_week, start_time, end_time,
            venue, lecturer, slot_type, color_index, source)
         VALUES ?`,
        [slotRows]
      );
      result.timetable = slotRows.length;
    }

    // ── Grades → gpa_courses + gpa_assessments ──
    // Only the portal's current semester is replaced. When the portal has moved on
    // to a new semester, the old one is kept as history (its GPA still counts in CGPA).
    const gradeCourses = grades.courses || [];
    if (gradeCourses.length) {
      const portalSemester = gradeCourses.find(c => c.semester)?.semester || null;
      await ensureGpaHistory();
      const moved = await archiveIfNewSemester(userId, portalSemester);
      if (moved.archived) result.archivedSemester = moved.previous;
      await db.query(
        `DELETE FROM gpa_courses
          WHERE user_id = ? AND source = 'portal' AND (archived_at IS NULL OR semester <=> ?)`,
        [userId, portalSemester]
      );
    }
    for (const c of gradeCourses) {
      const [r] = await db.query(
        `INSERT INTO gpa_courses (user_id, course_code, course_name, credit_hours, semester, source)
         VALUES (?, ?, ?, ?, ?, 'portal')`,
        [userId, c.course_code || null, c.course_name, c.credit_hours || 3, c.semester || null]
      );
      const courseId = r.insertId;
      const aRows = (c.assessments || []).map((a) => [
        courseId, userId, a.name, a.weight, a.score ?? null, a.max_score ?? 100,
      ]);
      if (aRows.length) {
        await db.query(
          `INSERT INTO gpa_assessments (gpa_course_id, user_id, name, weight, score, max_score)
           VALUES ?`,
          [aRows]
        );
      }
      result.grades++;
    }

    // ── Assignments → tasks ──
    result.assignments = (await saveAssignments(userId, assignments.assignments || [])).count;

    return res.json({
      success: true,
      message: `Synced ${result.timetable} classes, ${result.grades} courses, ${result.assignments} assignments`
        + (result.archivedSemester ? `. ${result.archivedSemester} moved to GPA history` : ''),
      synced: result,
    });
  } catch (err) {
    console.error('portal sync error:', err);
    return res.status(500).json({ success: false, message: 'Sync failed' });
  }
}

// Answer a live portal read that failed. Returns true if it handled the error.
function sendPortalError(res, e) {
  if (e.code === 'PORTAL_AUTH') {
    res.status(401).json({
      success: false, needsConnect: true,
      message: 'Portal session expired — please reconnect your portal account',
    });
    return true;
  }
  if (e.status === 404) {
    res.status(404).json({ success: false, message: e.message });
    return true;
  }
  return false;
}

// ── GET /courses ──────────────────────────────────────────────────────────────
// The student's enrolled courses, read live from the portal.
async function courses(req, res) {
  try {
    const token = await getStoredToken(req.user.id);
    if (!token) {
      return res.status(400).json({ success: false, message: 'Portal not connected', needsConnect: true });
    }
    const data = await portal.getCourses(token);
    return res.json({ success: true, courses: data.courses || [] });
  } catch (err) {
    if (sendPortalError(res, err)) return;
    console.error('portal courses error:', err);
    return res.status(502).json({ success: false, message: err.message || 'Could not load courses' });
  }
}

// ── GET /courses/:code/materials ──────────────────────────────────────────────
// Lecturer uploads for one course (General / Week 1–14), read live from the
// portal, plus the course's name and lecturer for the page header. Uploaded
// files get a signed `file_path` the app can open in the phone's browser.
async function courseMaterials(req, res) {
  try {
    const token = await getStoredToken(req.user.id);
    if (!token) {
      return res.status(400).json({ success: false, message: 'Portal not connected', needsConnect: true });
    }
    const { code } = req.params;
    const [data, courseList] = await Promise.all([
      portal.getCourseMaterials(token, code),
      portal.getCourses(token),
    ]);
    const card = (courseList.courses || []).find((c) => c.code === code);
    const materials = (data.materials || []).map((m) => {
      const item = {
        id: m.id, section: m.section, kind: m.kind, title: m.title, notes: m.notes || '',
        lecturer_name: m.lecturer_name, uploaded_at: m.uploaded_at,
        url: m.url || null, original_name: m.original_name || null, size_bytes: m.size_bytes || null,
      };
      if (m.stored_name) {
        const link = jwt.sign(
          { uid: req.user.id, id: m.id },
          process.env.JWT_SECRET,
          { audience: FILE_LINK_AUDIENCE, expiresIn: FILE_LINK_TTL }
        );
        item.file_path = `/portal-link/files/${link}`;
      }
      return item;
    });
    return res.json({
      success: true,
      course: card ? { code: card.code, name: card.name, lecturer: card.lecturer } : { code },
      materials,
    });
  } catch (err) {
    if (sendPortalError(res, err)) return;
    console.error('portal materials error:', err);
    return res.status(502).json({ success: false, message: err.message || 'Could not load course materials' });
  }
}

// ── GET /files/:link ──────────────────────────────────────────────────────────
// Streams a course file from the portal. No app login header: the signed link
// from courseMaterials() is the authorisation.
async function materialFile(req, res) {
  let claims;
  try {
    claims = jwt.verify(req.params.link, process.env.JWT_SECRET, { audience: FILE_LINK_AUDIENCE });
  } catch (_) {
    return res.status(403).type('text/plain').send('This link has expired. Go back to the course page in UniHub and open the file again.');
  }
  try {
    const token = await getStoredToken(claims.uid);
    if (!token) return res.status(403).type('text/plain').send('Your student portal is not connected.');
    const file = await portal.getMaterialFile(token, claims.id);
    res.set('Content-Type', file.contentType);
    if (file.disposition) res.set('Content-Disposition', file.disposition);
    return res.send(file.buffer);
  } catch (err) {
    if (err.code === 'PORTAL_AUTH') {
      return res.status(403).type('text/plain').send('Your portal session expired. Reconnect your portal in UniHub and try again.');
    }
    console.error('portal file error:', err);
    return res.status(err.status === 404 ? 404 : 502).type('text/plain').send(err.message || 'Could not open the file.');
  }
}

// ── Assignment submissions ────────────────────────────────────────────────────
// The file goes to the portal (the portal is where the lecturer sees it); UniHub
// just forwards it and ticks the matching task off.
const SUBMISSION_LINK_AUDIENCE = 'portal-submission';

const setTaskDone = (userId, assignmentId, done) => db.query(
  'UPDATE tasks SET is_done = ? WHERE user_id = ? AND moodle_id = ?',
  [done ? 1 : 0, userId, `portal_${assignmentId}`]
);

function submissionView(userId, assignmentId, s) {
  if (!s) return null;
  const link = jwt.sign({ uid: userId, aid: String(assignmentId) }, process.env.JWT_SECRET,
    { audience: SUBMISSION_LINK_AUDIENCE, expiresIn: FILE_LINK_TTL });
  return { ...s, file_path: `/portal-link/submission-files/${link}` };
}

// GET /submissions → { submissions: { [assignmentId]: { submission, can_change, due_date, due_time } } }
async function listSubmissions(req, res) {
  try {
    const token = await getStoredToken(req.user.id);
    if (!token) return res.status(400).json({ success: false, message: 'Portal not connected', needsConnect: true });
    const data = await portal.getAssignments(token);
    const out = {};
    for (const a of data.assignments || []) {
      out[a.id] = {
        submission: submissionView(req.user.id, a.id, a.submission),
        can_change: !!a.can_change,
        due_date: a.due_date, due_time: a.due_time || null,
        description: a.description || '', lecturer: a.lecturer || null,
      };
    }
    return res.json({ success: true, submissions: out });
  } catch (err) {
    if (sendPortalError(res, err)) return;
    console.error('portal submissions error:', err);
    return res.status(502).json({ success: false, message: err.message || 'Could not load submissions' });
  }
}

// POST /assignments/:id/submission  multipart: file
async function submit(req, res) {
  try {
    if (!req.file) return res.status(400).json({ success: false, message: 'Choose a file to submit' });
    const token = await getStoredToken(req.user.id);
    if (!token) return res.status(400).json({ success: false, message: 'Portal not connected', needsConnect: true });
    const data = await portal.submitAssignment(token, req.params.id, req.file);
    await setTaskDone(req.user.id, req.params.id, true);
    return res.status(201).json({
      success: true,
      message: data.submission?.late ? 'Submitted (late)' : 'Submitted',
      submission: submissionView(req.user.id, req.params.id, data.submission),
    });
  } catch (err) {
    if (sendPortalError(res, err)) return;
    const status = [400, 404, 409].includes(err.status) ? err.status : 502;
    if (status === 502) console.error('portal submit error:', err);
    return res.status(status).json({ success: false, message: err.message || 'Could not submit' });
  }
}

// DELETE /assignments/:id/submission — only before the deadline (the portal checks)
async function unsubmit(req, res) {
  try {
    const token = await getStoredToken(req.user.id);
    if (!token) return res.status(400).json({ success: false, message: 'Portal not connected', needsConnect: true });
    await portal.removeSubmission(token, req.params.id);
    await setTaskDone(req.user.id, req.params.id, false);
    return res.json({ success: true, message: 'Submission removed' });
  } catch (err) {
    if (sendPortalError(res, err)) return;
    const status = [400, 404, 409].includes(err.status) ? err.status : 502;
    if (status === 502) console.error('portal unsubmit error:', err);
    return res.status(status).json({ success: false, message: err.message || 'Could not remove the submission' });
  }
}

// GET /submission-files/:link — the student's own file, opened in the phone's browser
async function submissionFile(req, res) {
  let claims;
  try {
    claims = jwt.verify(req.params.link, process.env.JWT_SECRET, { audience: SUBMISSION_LINK_AUDIENCE });
  } catch (_) {
    return res.status(403).type('text/plain').send('This link has expired. Go back to UniHub and open your submission again.');
  }
  try {
    const token = await getStoredToken(claims.uid);
    if (!token) return res.status(403).type('text/plain').send('Your student portal is not connected.');
    const file = await portal.getSubmissionFile(token, claims.aid);
    res.set('Content-Type', file.contentType);
    if (file.disposition) res.set('Content-Disposition', file.disposition);
    return res.send(file.buffer);
  } catch (err) {
    if (err.code === 'PORTAL_AUTH') {
      return res.status(403).type('text/plain').send('Your portal session expired. Reconnect your portal in UniHub and try again.');
    }
    return res.status(err.status === 404 ? 404 : 502).type('text/plain').send(err.message || 'Could not open the file.');
  }
}

module.exports = {
  status, connect, disconnect, sync, courses, courseMaterials, materialFile, syncAssignments,
  listSubmissions, submit, unsubmit, submissionFile,
};

