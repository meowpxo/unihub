const db = require('../config/db');
const { ensureGpaHistory } = require('../utils/gpaHistory');

// Malaysian grading scale (common public university scale)
const GRADE_STEPS = [
  { min: 80, grade: 'A',  gp: 4.00 },
  { min: 75, grade: 'A-', gp: 3.67 },
  { min: 70, grade: 'B+', gp: 3.33 },
  { min: 65, grade: 'B',  gp: 3.00 },
  { min: 60, grade: 'B-', gp: 2.67 },
  { min: 55, grade: 'C+', gp: 2.33 },
  { min: 50, grade: 'C',  gp: 2.00 },
  { min: 45, grade: 'D',  gp: 1.00 },
  { min: 0,  grade: 'F',  gp: 0.00 },
];

function gradeFromPct(pct) {
  const step = GRADE_STEPS.find(s => pct >= s.min) || GRADE_STEPS[GRADE_STEPS.length - 1];
  return { grade: step.grade, gp: step.gp };
}

// Lowest grade that still reaches a target grade point (3.5 -> A-, 3.0 -> B).
function minGradeForGpa(target) {
  const t = Math.min(Math.max(target, 0), 4);
  const ascending = [...GRADE_STEPS].reverse();
  return ascending.find(s => s.gp >= t - 1e-9) || GRADE_STEPS[0];
}

// Final percentage and grade for one course from its marked assessments (null if none).
function courseResult(assessments) {
  let weightedScore = 0, totalWeight = 0;
  for (const a of assessments) {
    if (a.score !== null && a.score !== undefined && parseFloat(a.max_score) > 0) {
      weightedScore += (parseFloat(a.score) / parseFloat(a.max_score)) * 100 * parseFloat(a.weight);
      totalWeight   += parseFloat(a.weight);
    }
  }
  if (totalWeight <= 0) return { totalPct: null, grade: null, gradePoint: null };
  const pct = weightedScore / totalWeight;
  const g = gradeFromPct(pct);
  return { totalPct: Math.round(pct * 10) / 10, grade: g.grade, gradePoint: g.gp };
}

// Credit-hour weighted GPA of graded courses → { gpa, creditHours, points }
function gpaOf(courses) {
  let points = 0, creditHours = 0;
  for (const c of courses) {
    if (c.gradePoint === null) continue;
    points      += c.gradePoint * c.credit_hours;
    creditHours += c.credit_hours;
  }
  return { gpa: creditHours > 0 ? Math.round((points / creditHours) * 100) / 100 : null, creditHours, points };
}

// The label most current courses share, e.g. "Semester 5, 2025/2026".
function currentSemesterLabel(courses) {
  const counts = {};
  for (const c of courses) if (c.semester) counts[c.semester] = (counts[c.semester] || 0) + 1;
  return Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] || null;
}

// All of a student's courses with their grades, split into current and history.
async function loadCourses(userId) {
  await ensureGpaHistory();
  const [courses] = await db.query(
    'SELECT * FROM gpa_courses WHERE user_id = ? ORDER BY created_at DESC',
    [userId]
  );
  const current = [], archived = [];
  for (const c of courses) {
    const [assessments] = await db.query(
      'SELECT * FROM gpa_assessments WHERE gpa_course_id = ? ORDER BY created_at ASC, id ASC',
      [c.id]
    );
    const row = { ...c, assessments, ...courseResult(assessments) };
    (c.archived_at ? archived : current).push(row);
  }

  // Group finished courses by semester, most recently finished first
  const groups = new Map();
  for (const c of archived) {
    const key = c.semester || 'Earlier courses';
    if (!groups.has(key)) groups.set(key, { semester: key, archivedAt: c.archived_at, courses: [] });
    const g = groups.get(key);
    g.courses.push(c);
    if (new Date(c.archived_at) > new Date(g.archivedAt)) g.archivedAt = c.archived_at;
  }
  const history = [...groups.values()]
    .sort((a, b) => new Date(b.archivedAt) - new Date(a.archivedAt))
    .map(g => {
      const { gpa, creditHours } = gpaOf(g.courses);
      return {
        semester: g.semester, archivedAt: g.archivedAt, gpa, creditHours,
        courses: g.courses.map(c => ({
          id: c.id, course_code: c.course_code, course_name: c.course_name, credit_hours: c.credit_hours,
          totalPct: c.totalPct, grade: c.grade, gradePoint: c.gradePoint,
        })),
      };
    });

  return { current, archived, history };
}

// GET /api/gpa/summary
// gpa  = this semester only (resets each semester)
// cgpa = every semester, current and history (carries on)
async function getSummary(req, res) {
  try {
    const { current, archived, history } = await loadCourses(req.user.id);
    const sem = gpaOf(current);
    const all = gpaOf([...current, ...archived]);
    return res.json({
      success: true,
      currentSemester:     currentSemesterLabel(current),
      semesterGpa:         sem.gpa,
      semesterCreditHours: sem.creditHours,
      cgpa:                all.gpa,
      totalCreditHours:    all.creditHours,
      courses:             current,
      history,
    });
  } catch (err) {
    console.error('getSummary error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
}

// POST /api/gpa/courses
async function addCourse(req, res) {
  try {
    const { course_code, course_name, credit_hours, semester } = req.body;
    if (!course_name) {
      return res.status(400).json({ success: false, message: 'Course name is required' });
    }
    const [result] = await db.query(
      `INSERT INTO gpa_courses (user_id, course_code, course_name, credit_hours, semester)
       VALUES (?, ?, ?, ?, ?)`,
      [req.user.id, course_code || null, course_name, credit_hours || 3, semester || null]
    );
    return res.status(201).json({ success: true, id: result.insertId, message: 'Course added' });
  } catch (err) {
    console.error('addCourse error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
}

// PUT /api/gpa/courses/:id
async function updateCourse(req, res) {
  try {
    const { id } = req.params;
    const { course_code, course_name, credit_hours, semester } = req.body;
    const [result] = await db.query(
      `UPDATE gpa_courses SET course_code=?, course_name=?, credit_hours=?, semester=?
       WHERE id=? AND user_id=?`,
      [course_code || null, course_name, credit_hours || 3, semester || null, id, req.user.id]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: 'Course not found' });
    }
    return res.json({ success: true, message: 'Course updated' });
  } catch (err) {
    console.error('updateCourse error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
}

// DELETE /api/gpa/courses/:id
async function deleteCourse(req, res) {
  try {
    const { id } = req.params;
    const [result] = await db.query(
      'DELETE FROM gpa_courses WHERE id=? AND user_id=?',
      [id, req.user.id]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: 'Course not found' });
    }
    return res.json({ success: true, message: 'Course deleted' });
  } catch (err) {
    console.error('deleteCourse error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
}

// POST /api/gpa/courses/:courseId/assessments
async function addAssessment(req, res) {
  try {
    const { courseId } = req.params;
    const { name, weight, score, max_score } = req.body;

    if (!name || weight === undefined) {
      return res.status(400).json({ success: false, message: 'Name and weight are required' });
    }

    const [courses] = await db.query(
      'SELECT id FROM gpa_courses WHERE id=? AND user_id=?',
      [courseId, req.user.id]
    );
    if (courses.length === 0) {
      return res.status(404).json({ success: false, message: 'Course not found' });
    }

    const [result] = await db.query(
      `INSERT INTO gpa_assessments (gpa_course_id, user_id, name, weight, score, max_score)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [courseId, req.user.id, name, weight, score ?? null, max_score ?? 100]
    );
    return res.status(201).json({ success: true, id: result.insertId, message: 'Assessment added' });
  } catch (err) {
    console.error('addAssessment error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
}

// PUT /api/gpa/assessments/:id
async function updateAssessment(req, res) {
  try {
    const { id } = req.params;
    const { name, weight, score, max_score } = req.body;
    const [result] = await db.query(
      `UPDATE gpa_assessments SET name=?, weight=?, score=?, max_score=?
       WHERE id=? AND user_id=?`,
      [name, weight, score ?? null, max_score ?? 100, id, req.user.id]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: 'Assessment not found' });
    }
    return res.json({ success: true, message: 'Assessment updated' });
  } catch (err) {
    console.error('updateAssessment error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
}

// DELETE /api/gpa/assessments/:id
async function deleteAssessment(req, res) {
  try {
    const { id } = req.params;
    const [result] = await db.query(
      'DELETE FROM gpa_assessments WHERE id=? AND user_id=?',
      [id, req.user.id]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: 'Assessment not found' });
    }
    return res.json({ success: true, message: 'Assessment deleted' });
  } catch (err) {
    console.error('deleteAssessment error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
}

// ── Module 9: Academic Performance Prediction ────────────────────────────────
const round1 = n => Math.round(n * 10) / 10;
const round2 = n => Math.round(n * 100) / 100;
const clampPct = n => Math.min(100, Math.max(0, n));

// What the student must average on the remaining assessments to reach `threshold`
// (a final course percentage). earnedPoints = points already banked out of 100.
function requiredOnRemaining(threshold, earnedPoints, remainingWeight) {
  if (remainingWeight <= 0) {
    return { status: earnedPoints >= threshold ? 'secured' : 'unreachable', neededPct: null };
  }
  const needed = ((threshold - earnedPoints) / remainingWeight) * 100;
  if (needed <= 0)   return { status: 'secured',     neededPct: 0 };
  if (needed > 100)  return { status: 'unreachable', neededPct: round1(needed) };
  return { status: 'achievable', neededPct: round1(needed) };
}

// Projects one course from the marks entered so far.
function predictCourse(course, assessments, targetStep) {
  const scored = assessments
    .filter(a => a.score !== null && a.score !== undefined && parseFloat(a.max_score) > 0)
    .map(a => ({
      weight: parseFloat(a.weight),
      pct:    (parseFloat(a.score) / parseFloat(a.max_score)) * 100,
    }));

  const base = {
    id: course.id, course_code: course.course_code, course_name: course.course_name,
    credit_hours: course.credit_hours, hasMarks: scored.length > 0,
  };
  if (!scored.length) return base;

  const earnedWeight    = scored.reduce((s, a) => s + a.weight, 0);
  const earnedPoints    = scored.reduce((s, a) => s + (a.pct * a.weight) / 100, 0);
  const remainingWeight = Math.max(0, 100 - earnedWeight);
  const currentPct      = earnedWeight > 0 ? (earnedPoints / earnedWeight) * 100 : 0;

  // Trend: the latest two marks against everything before them.
  let trend = null;
  let recentPct = currentPct;
  if (scored.length >= 2) {
    const recent  = scored.slice(-2);
    const earlier = scored.slice(0, -2);
    recentPct = recent.reduce((s, a) => s + a.pct, 0) / recent.length;
    if (earlier.length) {
      const earlierPct = earlier.reduce((s, a) => s + a.pct, 0) / earlier.length;
      const diff = recentPct - earlierPct;
      trend = diff >= 5 ? 'improving' : diff <= -5 ? 'declining' : 'steady';
    } else {
      trend = 'steady';
    }
  }

  // Expected score on the remaining work: the overall average, leaning towards recent form.
  const expectedPct  = clampPct(scored.length >= 2 ? 0.5 * currentPct + 0.5 * recentPct : currentPct);
  const projectedPct = clampPct(earnedPoints + (remainingWeight * expectedPct) / 100);
  const projected    = gradeFromPct(projectedPct);

  const ladder = ['A', 'B+', 'B', 'C'].map(g => {
    const step = GRADE_STEPS.find(s => s.grade === g);
    return { grade: g, minPct: step.min, ...requiredOnRemaining(step.min, earnedPoints, remainingWeight) };
  });

  return {
    ...base,
    currentPct:      round1(currentPct),
    earnedWeight:    round1(earnedWeight),
    remainingWeight: round1(remainingWeight),
    expectedPct:     round1(expectedPct),
    projectedPct:    round1(projectedPct),
    projectedGrade:  projected.grade,
    projectedGP:     projected.gp,
    maxPossiblePct:  round1(clampPct(earnedPoints + remainingWeight)),
    trend,
    ladder,
    target: targetStep
      ? { grade: targetStep.grade, minPct: targetStep.min, ...requiredOnRemaining(targetStep.min, earnedPoints, remainingWeight) }
      : null,
  };
}

// GET /api/gpa/prediction?target=3.5
// Projects the current semester. The target is a GPA for this semester; the
// projected CGPA adds the finished semesters from history.
async function getPrediction(req, res) {
  try {
    const parsed = parseFloat(req.query.target);
    const target = parsed > 0 && parsed <= 4 ? parsed : null;
    const targetStep = target !== null ? minGradeForGpa(target) : null;

    const { current, archived } = await loadCourses(req.user.id);
    const past = gpaOf(archived);   // finished semesters

    const results = [];
    let projGP = 0, nowGP = 0, bestGP = 0, semCH = 0;

    for (const c of current) {
      const p = predictCourse(c, c.assessments, targetStep);
      results.push(p);
      if (p.hasMarks) {
        projGP += p.projectedGP * c.credit_hours;
        nowGP  += gradeFromPct(p.currentPct).gp * c.credit_hours;
        // Best case: full marks on every assessment that is still to come
        bestGP += gradeFromPct(p.maxPossiblePct).gp * c.credit_hours;
        semCH  += c.credit_hours;
      }
    }

    const per = (gp, ch) => (ch > 0 ? round2(gp / ch) : null);
    const projectedGpa  = per(projGP, semCH);
    const currentGpa    = per(nowGP,  semCH);
    const bestCaseGpa   = per(bestGP, semCH);
    const projectedCgpa = per(past.points + projGP, past.creditHours + semCH);

    let status = null;
    if (target !== null && projectedGpa !== null) {
      status = bestCaseGpa < target - 1e-9 ? 'unreachable'
             : projectedGpa >= target ? 'on_track'
             : projectedGpa >= target - 0.3 ? 'at_risk'
             : 'off_track';
    }

    return res.json({
      success: true,
      target,
      targetGrade: targetStep ? { grade: targetStep.grade, minPct: targetStep.min } : null,
      currentGpa,
      projectedGpa,
      bestCaseGpa,
      projectedCgpa,
      pastCgpa: past.gpa,
      status,
      courses: results,
    });
  } catch (err) {
    console.error('getPrediction error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
}

module.exports = {
  getSummary, getPrediction, addCourse, updateCourse, deleteCourse,
  addAssessment, updateAssessment, deleteAssessment,
};
