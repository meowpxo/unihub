/**
 * expoPush.js — send push notifications through Expo's push service.
 *
 * The app registers an Expo push token (ExponentPushToken[...]) with the backend;
 * we POST messages to Expo, which delivers them via FCM (Android) / APNs (iOS).
 * Docs: https://docs.expo.dev/push-notifications/sending-notifications/
 */

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const BATCH_SIZE    = 100;   // Expo accepts at most 100 messages per request

const isExpoToken = (t) => /^Expo(nent)?PushToken\[.+\]$/.test(String(t || ''));

/**
 * Send one notification to many tokens.
 * Returns { ok: [token, ...], invalid: [token, ...] } — `invalid` tokens belong to
 * uninstalled apps / revoked permissions and should be deleted.
 */
async function sendPush(tokens, { title, body, data }) {
  const valid = [...new Set(tokens)].filter(isExpoToken);
  const result = { ok: [], invalid: tokens.filter((t) => !isExpoToken(t)) };

  for (let i = 0; i < valid.length; i += BATCH_SIZE) {
    const batch = valid.slice(i, i + BATCH_SIZE);
    const messages = batch.map((to) => ({
      to, title, body, data, sound: 'default', channelId: 'course-updates', priority: 'high',
    }));
    try {
      const res = await fetch(EXPO_PUSH_URL, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(messages),
      });
      const json = await res.json().catch(() => ({}));
      const tickets = Array.isArray(json.data) ? json.data : [];
      batch.forEach((token, idx) => {
        const t = tickets[idx];
        if (t?.status === 'ok') result.ok.push(token);
        else if (t?.details?.error === 'DeviceNotRegistered') result.invalid.push(token);
        else console.warn('[push] not delivered to', token, t?.message || json.errors || res.status);
      });
    } catch (e) {
      console.warn('[push] Expo push request failed:', e.message);
    }
  }
  return result;
}

module.exports = { sendPush, isExpoToken };
