/**
 * portalClient.js
 *
 * Talks to the student learning portal on the app's behalf. In development this
 * is the mock portal (mock-portal/, http://localhost:4000). In production you'd
 * point PORTAL_URL at the real portal and adapt these calls to its real API.
 *
 * Flow: the student links their portal account once (connect -> login), we keep
 * the returned session token, and sync uses it to pull timetable/grades/tasks.
 */

const PORTAL_URL =
  process.env.PORTAL_URL || process.env.MOODLE_URL || 'http://localhost:4000';

// fetch() that turns a network failure (portal down / wrong URL) into a clear message.
async function portalFetch(path, options) {
  try {
    return await fetch(`${PORTAL_URL}${path}`, options);
  } catch (e) {
    console.error(`[portal] cannot reach ${PORTAL_URL}:`, e.cause?.code || e.message);
    throw new Error('Cannot reach the student portal right now. Please try again later.');
  }
}

// Log in to the portal with the student's portal credentials.
// Returns { token, student }.
async function portalLogin(username, password) {
  const res = await portalFetch('/api/portal/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success) {
    const err = new Error(data.message || 'Portal login failed');
    err.status = res.status;
    throw err;
  }
  return data; // { success, token, student }
}

// GET a portal endpoint with the student's stored session token.
async function portalGet(path, token) {
  const res = await portalFetch(path, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) {
    const err = new Error('Portal session expired');
    err.code = 'PORTAL_AUTH';
    throw err;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success) {
    const err = new Error(data.message || `Portal request failed: ${path}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// Download a lecturer-uploaded course file (e.g. the CLP) with the student's
// session token. Returns { buffer, contentType, disposition }.
async function getMaterialFile(token, id) {
  const path = `/api/portal/materials/${encodeURIComponent(id)}/file`;
  const res = await portalFetch(path, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 401) {
    const err = new Error('Portal session expired');
    err.code = 'PORTAL_AUTH';
    throw err;
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const err = new Error(data.message || 'Could not download the file from the portal');
    err.status = res.status;
    throw err;
  }
  return {
    buffer:      Buffer.from(await res.arrayBuffer()),
    contentType: res.headers.get('content-type') || '',
    disposition: res.headers.get('content-disposition'),
  };
}

// POST/DELETE to a portal endpoint with the student's token; same error handling as portalGet.
async function portalSend(path, token, { method = 'POST', body } = {}) {
  const res = await portalFetch(path, { method, body, headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 401) {
    const err = new Error('Portal session expired');
    err.code = 'PORTAL_AUTH';
    throw err;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success) {
    const err = new Error(data.message || `Portal request failed: ${path}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// Submit a file for an assignment. file = { buffer, originalname, mimetype } (from multer).
function submitAssignment(token, id, file) {
  const form = new FormData();
  form.append('file', new Blob([file.buffer], { type: file.mimetype || 'application/octet-stream' }), file.originalname);
  return portalSend(`/api/portal/assignments/${encodeURIComponent(id)}/submission`, token, { body: form });
}

function removeSubmission(token, id) {
  return portalSend(`/api/portal/assignments/${encodeURIComponent(id)}/submission`, token, { method: 'DELETE' });
}

// The student's own submitted file. Returns { buffer, contentType, disposition }.
async function getSubmissionFile(token, id) {
  const res = await portalFetch(`/api/portal/assignments/${encodeURIComponent(id)}/submission/file`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) throw Object.assign(new Error('Portal session expired'), { code: 'PORTAL_AUTH' });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw Object.assign(new Error(data.message || 'Could not download your submission'), { status: res.status });
  }
  return {
    buffer:      Buffer.from(await res.arrayBuffer()),
    contentType: res.headers.get('content-type') || '',
    disposition: res.headers.get('content-disposition'),
  };
}

module.exports = {
  PORTAL_URL,
  submitAssignment,
  removeSubmission,
  getSubmissionFile,
  portalLogin,
  getProfile:     (t) => portalGet('/api/portal/profile', t),
  getTimetable:   (t) => portalGet('/api/portal/timetable', t),
  getGrades:      (t) => portalGet('/api/portal/grades', t),
  getAssignments: (t) => portalGet('/api/portal/assignments', t),
  getCourses:     (t) => portalGet('/api/portal/courses', t),
  getCourseMaterials: (t, code) => portalGet(`/api/portal/courses/${encodeURIComponent(code)}/materials`, t),
  getMaterialFile,
  downloadMaterial: getMaterialFile,   // name used by the Exam Prep / CLP reader
};
