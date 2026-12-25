/**
 * submissions.js — student assignment submissions for the mock portal.
 *
 * One submission per student per assignment (a new upload replaces the old one),
 * like Moodle's single-file assignment. Details are saved to submissions.json and
 * the files to uploads/submissions/, so they survive restarts.
 *
 * Assignment ids are the ones /api/portal/assignments returns: "L12" for an
 * assignment a lecturer posted (material 12), or a number for the seeded ones.
 */

const fs   = require('fs');
const path = require('path');

const FILE       = path.join(__dirname, 'submissions.json');
const UPLOAD_DIR = path.join(__dirname, 'uploads', 'submissions');

let db = { nextId: 1, submissions: [] };

function load() {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  try {
    db = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (!db || !Array.isArray(db.submissions)) throw new Error('bad file');
  } catch {
    db = { nextId: 1, submissions: [] };
  }
}

function save() {
  try { fs.writeFileSync(FILE, JSON.stringify(db, null, 2)); }
  catch (e) { console.warn('[submissions] could not save submissions.json:', e.message); }
}

const filePath = (s) => path.join(UPLOAD_DIR, s.stored_name);
const removeFile = (s) => { try { fs.unlinkSync(filePath(s)); } catch { /* already gone */ } };

function find(studentId, assignmentId) {
  return db.submissions.find(s => s.student_id === studentId && s.assignment_id === String(assignmentId)) || null;
}

function byId(id) {
  return db.submissions.find(s => s.id === Number(id)) || null;
}

// Saves (or replaces) a student's submission for one assignment.
function submit({ student, assignment, file, late }) {
  const old = find(student.student_id, assignment.id);
  if (old) {
    removeFile(old);
    db.submissions = db.submissions.filter(s => s !== old);
  }
  const s = {
    id: db.nextId++,
    student_id:    student.student_id,
    student_name:  student.fullname,
    assignment_id: String(assignment.id),
    material_id:   assignment.material_id || null,
    course_code:   assignment.course_code,
    original_name: file.originalname,
    stored_name:   file.filename,
    size_bytes:    file.size,
    submitted_at:  new Date().toISOString(),
    late:          !!late,
  };
  db.submissions.push(s);
  save();
  return s;
}

function remove(studentId, assignmentId) {
  const s = find(studentId, assignmentId);
  if (!s) return false;
  removeFile(s);
  db.submissions = db.submissions.filter(x => x !== s);
  save();
  return true;
}

// All submissions for an assignment a lecturer posted (material id).
function forMaterial(materialId) {
  return db.submissions
    .filter(s => s.material_id === Number(materialId))
    .sort((a, b) => a.student_name.localeCompare(b.student_name));
}

const countForMaterial = (materialId) => db.submissions.filter(s => s.material_id === Number(materialId)).length;

// What a student or lecturer is shown about a submission (no stored file name).
function publicView(s) {
  if (!s) return null;
  return {
    id: s.id, student_id: s.student_id, student_name: s.student_name,
    file_name: s.original_name, size_bytes: s.size_bytes,
    submitted_at: s.submitted_at, late: s.late,
  };
}

load();

module.exports = { UPLOAD_DIR, find, byId, submit, remove, forMaterial, countForMaterial, publicView, filePath };
