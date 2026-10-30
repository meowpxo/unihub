/**
 * notificationsController.js — push notifications for lecturer uploads.
 *
 *   POST   /api/notifications/push-token        { token, platform }  register this phone
 *   DELETE /api/notifications/push-token        { token }            unregister (logout)
 *   GET    /api/notifications/unseen-materials                       catch-up check on app open
 *   POST   /api/notifications/portal-webhook    (from the mock portal, shared secret)
 *
 * Flow: a lecturer posts a material on the portal → the portal calls the webhook
 * with the material and the portal student IDs enrolled in that course → we map
 * those to UniHub users via portal_links and push to their registered phones.
 * Whatever a phone missed (offline, push failed) is picked up by the catch-up
 * check the next time the app opens. material_notifications stops duplicates.
 *
 * Requires migrations/004_push_notifications.sql.
 */

const db     = require('../config/db');
const portal = require('../utils/portalClient');
const { sendPush, isExpoToken } = require('../utils/expoPush');

const WEBHOOK_SECRET  = process.env.PORTAL_WEBHOOK_SECRET || 'unihub-dev-webhook';
const CATCH_UP_DAYS   = 14;   // don't announce materials older than this
const BASELINE_MARKER = 0;    // material_id row meaning "baseline already taken"

const KIND_LABEL = {
  clp: 'the Course Learning Plan', slides: 'slide notes', tutorial: 'a tutorial / lab sheet',
  other: 'a document', link: 'a link',
};

// Title/body shared by the push and the in-app catch-up notification.
function describe(m) {
  return {
    title: `New in ${m.course_code}${m.course_name ? ` · ${m.course_name}` : ''}`,
    body:  `${m.lecturer_name || 'Your lecturer'} posted ${KIND_LABEL[m.kind] || 'new material'}: ${m.title}`,
    data:  { type: 'material', course_code: m.course_code, course_name: m.course_name || '', material_id: m.id },
  };
}

async function markNotified(userIds, materialId) {
  if (!userIds.length) return;
  await db.query(
    'INSERT IGNORE INTO material_notifications (user_id, material_id) VALUES ?',
    [userIds.map((u) => [u, materialId])]
  );
}

// ── POST /push-token ──────────────────────────────────────────────────────────
async function registerToken(req, res) {
  try {
    const { token, platform } = req.body || {};
    if (!isExpoToken(token)) {
      return res.status(400).json({ success: false, message: 'A valid Expo push token is required' });
    }
    // A device belongs to whoever is logged in on it now (handles account switching).
    await db.query(
      `INSERT INTO push_tokens (user_id, token, platform) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE user_id = VALUES(user_id), platform = VALUES(platform), updated_at = NOW()`,
      [req.user.id, token, platform || null]
    );
    return res.json({ success: true });
  } catch (err) {
    console.error('registerToken error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
}

// ── DELETE /push-token ────────────────────────────────────────────────────────
async function removeToken(req, res) {
  try {
    const { token } = req.body || {};
    if (token) await db.query('DELETE FROM push_tokens WHERE token = ? AND user_id = ?', [token, req.user.id]);
    return res.json({ success: true });
  } catch (err) {
    console.error('removeToken error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
}

// ── GET /unseen-materials ─────────────────────────────────────────────────────
// Recent materials in the student's courses that they haven't been told about.
// Returned items are marked as notified, so each one is only ever returned once.
// The very first call just records a baseline (no flood of old uploads).
async function unseenMaterials(req, res) {
  const userId = req.user.id;
  try {
    const [[link]] = await db.query('SELECT portal_token FROM portal_links WHERE user_id = ?', [userId]);
    if (!link) return res.json({ success: true, materials: [] });

    let courses;
    try {
      courses = (await portal.getCourses(link.portal_token)).courses || [];
    } catch (_) {
      return res.json({ success: true, materials: [] });   // portal down / session expired: try next time
    }

    const since = Date.now() - CATCH_UP_DAYS * 86400000;
    const lists = await Promise.all(courses.map((c) =>
      portal.getCourseMaterials(link.portal_token, c.code)
        .then((d) => (d.materials || []).map((m) => ({ ...m, course_name: m.course_name || c.name })))
        .catch(() => [])
    ));
    const recent = lists.flat().filter((m) =>
      Number.isInteger(Number(m.id)) && new Date(m.uploaded_at).getTime() >= since);

    const [rows] = await db.query('SELECT material_id FROM material_notifications WHERE user_id = ?', [userId]);
    const seen = new Set(rows.map((r) => r.material_id));

    if (!seen.has(BASELINE_MARKER)) {
      await markNotified([userId], BASELINE_MARKER);
      for (const m of recent) await markNotified([userId], Number(m.id));
      return res.json({ success: true, materials: [] });
    }

    const unseen = recent
      .filter((m) => !seen.has(Number(m.id)))
      .sort((a, b) => b.uploaded_at.localeCompare(a.uploaded_at));
    for (const m of unseen) await markNotified([userId], Number(m.id));

    return res.json({ success: true, materials: unseen.map((m) => ({ id: m.id, ...describe(m) })) });
  } catch (err) {
    console.error('unseenMaterials error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
}

// ── POST /portal-webhook ──────────────────────────────────────────────────────
// Called by the mock portal when a lecturer posts a material.
// Body: { material: { id, course_code, course_name, kind, title, lecturer_name }, student_ids: [...] }
async function portalWebhook(req, res) {
  if (req.get('X-Webhook-Secret') !== WEBHOOK_SECRET) {
    return res.status(401).json({ success: false, message: 'Bad webhook secret' });
  }
  try {
    const { material, student_ids } = req.body || {};
    if (!material?.id || !material?.course_code || !Array.isArray(student_ids)) {
      return res.status(400).json({ success: false, message: 'material and student_ids are required' });
    }
    if (!student_ids.length) return res.json({ success: true, users: 0, sent: 0 });

    const [links] = await db.query(
      'SELECT user_id FROM portal_links WHERE portal_username IN (?)', [student_ids.map(String)]);
    const userIds = links.map((l) => l.user_id);
    if (!userIds.length) return res.json({ success: true, users: 0, sent: 0 });

    const [tokens] = await db.query(
      'SELECT user_id, token FROM push_tokens WHERE user_id IN (?)', [userIds]);
    const { ok, invalid } = await sendPush(tokens.map((t) => t.token), describe(material));

    if (invalid.length) await db.query('DELETE FROM push_tokens WHERE token IN (?)', [invalid]);
    const pushedUsers = [...new Set(tokens.filter((t) => ok.includes(t.token)).map((t) => t.user_id))];
    await markNotified(pushedUsers, Number(material.id));

    console.log(`[push] ${material.course_code} "${material.title}": ${userIds.length} user(s), ${ok.length} device(s) notified`);
    return res.json({ success: true, users: userIds.length, sent: ok.length });
  } catch (err) {
    console.error('portalWebhook error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
}

module.exports = { registerToken, removeToken, unseenMaterials, portalWebhook };
