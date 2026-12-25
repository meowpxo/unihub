/**
 * notifications.js
 *
 * Deadline reminders and clash alerts, scheduled as local notifications on the
 * device (no push server needed). syncNotifications() wipes and re-schedules
 * everything from the latest tasks + clashes, so call it whenever that data may
 * have changed.
 *
 * Course updates (a lecturer posted new material) arrive as real push
 * notifications: the phone registers an Expo push token with the backend, and
 * the backend pushes when the portal reports an upload. As a fallback, each sync
 * also asks the backend for uploads this phone hasn't been told about yet.
 *
 * Expo Go on Android (SDK 53+) throws as soon as expo-notifications is imported,
 * so there the module is never loaded and everything below is a no-op. Use a
 * development build (npx expo run:android) to get notifications on Android.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import { Platform } from 'react-native';
import { apiFetch } from './api';

const isExpoGoAndroid =
  Platform.OS === 'android' &&
  Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

export const notificationsSupported = Platform.OS !== 'web' && !isExpoGoAndroid;

const Notifications = notificationsSupported ? require('expo-notifications') : null;

const PREF_KEYS = {
  deadlines: 'unihub_notif_deadlines',
  clash:     'unihub_notif_clash',
  uploads:   'unihub_notif_uploads',
  overdue:   'unihub_notif_overdue',
};
// Deadline reminder settings (Profile → Deadline Reminders), stored as one JSON value.
//   earlyDays  – start reminding this many days before the due date (0 = no early reminders)
//   earlyEvery – then repeat every N days until 2 days before (0 = only once)
//   earlyHour  – time of day for those early reminders
//   dayBefore / beforeHour – "Due tomorrow" reminder on/off and its time
//   dueDay    / dueHour    – "Due today" reminder on/off and its time
const REMINDER_SETTINGS_KEY = 'unihub_reminder_settings';
const OLD_REMINDER_KEYS = { beforeHour: 'unihub_remind_before_hour', dueHour: 'unihub_remind_due_hour' };
export const DEFAULT_REMINDERS = {
  earlyDays: 3, earlyEvery: 1, earlyHour: 9,
  dayBefore: true, beforeHour: 9,
  dueDay: true, dueHour: 8,
};
export const MAX_EARLY_DAYS = 14;
export const EARLY_EVERY_CHOICES = [
  { value: 1, label: 'Every day' },
  { value: 2, label: 'Every 2 days' },
  { value: 3, label: 'Every 3 days' },
  { value: 0, label: 'Only once' },
];
const OVERDUE_HOUR = 9;                        // "overdue" alert, the morning after the deadline
const CLASH_ALERTED_KEY = 'unihub_clash_alerted';
const OVERDUE_ALERTED_KEY = 'unihub_overdue_alerted';
const PUSH_TOKEN_KEY = 'unihub_push_token';
const CHANNEL_ID = 'reminders';
const UPLOADS_CHANNEL_ID = 'course-updates';   // must match backend/src/utils/expoPush.js
const MAX_SCHEDULED = 60;           // iOS keeps at most 64 pending notifications
const LOOKAHEAD_DAYS = 30;

Notifications?.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList:   true,
    shouldPlaySound:  true,
    shouldSetBadge:   false,
  }),
});

// ── Preferences (Profile toggles) ────────────────────────────────────────────
export async function getNotificationPrefs() {
  const [d, c, u, o] = await Promise.all([
    AsyncStorage.getItem(PREF_KEYS.deadlines),
    AsyncStorage.getItem(PREF_KEYS.clash),
    AsyncStorage.getItem(PREF_KEYS.uploads),
    AsyncStorage.getItem(PREF_KEYS.overdue),
  ]);
  return { deadlines: d !== '0', clash: c !== '0', uploads: u !== '0', overdue: o !== '0' };   // all on by default
}

// ── Deadline reminder settings (Profile → Deadline Reminders) ────────────────
function validInt(value, min, max, fallback) {
  const n = parseInt(value, 10);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

function cleanReminders(s = {}) {
  const d = DEFAULT_REMINDERS;
  return {
    earlyDays:  validInt(s.earlyDays, 0, MAX_EARLY_DAYS, d.earlyDays),
    earlyEvery: EARLY_EVERY_CHOICES.some(c => c.value === Number(s.earlyEvery)) ? Number(s.earlyEvery) : d.earlyEvery,
    earlyHour:  validInt(s.earlyHour, 0, 23, d.earlyHour),
    dayBefore:  typeof s.dayBefore === 'boolean' ? s.dayBefore : d.dayBefore,
    beforeHour: validInt(s.beforeHour, 0, 23, d.beforeHour),
    dueDay:     typeof s.dueDay === 'boolean' ? s.dueDay : d.dueDay,
    dueHour:    validInt(s.dueHour, 0, 23, d.dueHour),
  };
}

export async function getReminderSettings() {
  let saved = null;
  try { saved = JSON.parse(await AsyncStorage.getItem(REMINDER_SETTINGS_KEY)); } catch {}
  if (!saved) {
    // Keep the times chosen with the older "Reminder Times" screen
    const [b, d] = await Promise.all([
      AsyncStorage.getItem(OLD_REMINDER_KEYS.beforeHour),
      AsyncStorage.getItem(OLD_REMINDER_KEYS.dueHour),
    ]);
    saved = { beforeHour: b, dueHour: d };
  }
  return cleanReminders(saved);
}

export async function setReminderSettings(settings) {
  await AsyncStorage.setItem(REMINDER_SETTINGS_KEY, JSON.stringify(cleanReminders(settings)));
  return syncNotifications();
}

// Days before the due date that get an early reminder, e.g. 7 days every 2 → [7, 5, 3].
// Stops at 2; the day before and the due day have their own reminders.
export function earlyReminderDays({ earlyDays, earlyEvery }) {
  if (earlyDays < 2) return [];
  if (!earlyEvery) return [earlyDays];
  const days = [];
  for (let d = earlyDays; d >= 2; d -= earlyEvery) days.push(d);
  return days;
}

// One-line summary for the Profile row.
export function describeReminders(s) {
  const parts = [];
  const early = earlyReminderDays(s);
  if (early.length) {
    const every = EARLY_EVERY_CHOICES.find(c => c.value === s.earlyEvery);
    parts.push(s.earlyEvery ? `From ${s.earlyDays} days before, ${every.label.toLowerCase()}` : `${s.earlyDays} days before`);
  }
  if (s.dayBefore) parts.push(`day before ${formatHour(s.beforeHour)}`);
  if (s.dueDay)    parts.push(`due day ${formatHour(s.dueHour)}`);
  if (!parts.length) return 'No deadline reminders';
  const text = parts.join(' · ');
  return text[0].toUpperCase() + text.slice(1);
}

export function formatHour(hour) {
  return `${hour % 12 || 12}:00 ${hour < 12 ? 'AM' : 'PM'}`;
}

export async function setNotificationPref(name, enabled) {
  await AsyncStorage.setItem(PREF_KEYS[name], enabled ? '1' : '0');
  if (enabled) await ensurePermission();
  if (name === 'uploads' && !enabled) await unregisterPushToken();
  return syncNotifications();
}

// ── Permission + Android channels ────────────────────────────────────────────
async function ensurePermission() {
  if (!notificationsSupported) return false;
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
      name: 'Deadlines & clashes',
      importance: Notifications.AndroidImportance.HIGH,
    });
    await Notifications.setNotificationChannelAsync(UPLOADS_CHANNEL_ID, {
      name: 'Course updates',
      importance: Notifications.AndroidImportance.HIGH,
    });
  }
  const current = await Notifications.getPermissionsAsync();
  if (current.granted) return true;
  if (!current.canAskAgain) return false;
  const asked = await Notifications.requestPermissionsAsync();
  return asked.granted;
}

// ── Date helpers ─────────────────────────────────────────────────────────────
// Accepts 'YYYY-MM-DD' or an ISO timestamp and returns local midnight of that day.
function toLocalDay(value) {
  if (!value) return null;
  const s = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  const dt = new Date(s);
  return isNaN(dt) ? null : new Date(dt.getFullYear(), dt.getMonth(), dt.getDate());
}

function at(day, daysBefore, hour) {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() - daysBefore, hour, 0, 0);
}

function dayLabel(day) {
  return day.toLocaleDateString('en', { weekday: 'long', month: 'short', day: 'numeric' });
}

function ymd(day) {
  const p = n => String(n).padStart(2, '0');
  return `${day.getFullYear()}-${p(day.getMonth() + 1)}-${p(day.getDate())}`;
}

// ── Build the list of notifications to schedule ──────────────────────────────
function deadlineNotifications(tasks, now, times) {
  const out = [];
  for (const t of tasks) {
    if (t.is_done) continue;
    const due = toLocalDay(t.due_date);
    if (!due) continue;
    const course = t.course_code || t.course;
    const what = course ? `${t.title} (${course})` : t.title;
    const data = { type: 'deadline', taskId: t.id };
    for (const d of earlyReminderDays(times)) {
      out.push({ date: at(due, d, times.earlyHour), title: `Due in ${d} days`, body: `${what} · due ${dayLabel(due)}`, data });
    }
    if (times.dayBefore) out.push({ date: at(due, 1, times.beforeHour), title: 'Due tomorrow', body: what, data });
    if (times.dueDay)    out.push({ date: at(due, 0, times.dueHour),    title: 'Due today',    body: what, data });
  }
  return out.filter(n => n.date > now);
}

// Academic-calendar dates saved from a PDF (exams, registration, holidays...):
// a "Tomorrow" reminder at the day-before reminder time.
const EVENT_LABEL = {
  exam: 'Exam', holiday: 'Holiday', break: 'Semester break', registration: 'Registration',
  deadline: 'Deadline', orientation: 'Orientation', semester: 'Semester date', other: 'Academic date',
};

function academicDateNotifications(events, now, times) {
  const out = [];
  for (const e of events) {
    const day = toLocalDay(e.event_date);
    if (!day) continue;
    out.push({
      date:  at(day, 1, times.beforeHour),
      title: `Tomorrow: ${e.title}`,
      body:  `${EVENT_LABEL[e.event_type] || 'Academic date'} on ${dayLabel(day)}`,
      data:  { type: 'academic_date', eventId: e.id },
    });
  }
  return out.filter(n => n.date > now);
}

// Overdue alerts: one the morning after each deadline, plus a single summary
// (at most once a day) for tasks that are already overdue.
async function overdueNotifications(tasks, now) {
  const out = [];
  const today = toLocalDay(now.toISOString());
  const overdue = [];

  for (const t of tasks) {
    if (t.is_done) continue;
    const due = toLocalDay(t.due_date);
    if (!due) continue;
    const course = t.course_code || t.course;
    const what = course ? `${t.title} (${course})` : t.title;
    if (due < today) {
      overdue.push(what);
    } else {
      out.push({
        date: at(due, -1, OVERDUE_HOUR), title: 'Task overdue',
        body: `${what} was due ${dayLabel(due)}`,
        data: { type: 'overdue', taskId: t.id },
      });
    }
  }

  if (overdue.length && (await AsyncStorage.getItem(OVERDUE_ALERTED_KEY)) !== ymd(today)) {
    await AsyncStorage.setItem(OVERDUE_ALERTED_KEY, ymd(today));
    const more = overdue.length > 3 ? ` and ${overdue.length - 3} more` : '';
    out.push({
      date: null,
      title: overdue.length === 1 ? 'Task overdue' : `${overdue.length} tasks overdue`,
      body:  overdue.slice(0, 3).join(', ') + more,
      data:  { type: 'overdue' },
    });
  }
  return out.filter(n => !n.date || n.date > now);
}

async function clashNotifications(clashes, now) {
  const alerted = JSON.parse((await AsyncStorage.getItem(CLASH_ALERTED_KEY)) || '[]');
  const today = toLocalDay(now.toISOString());
  const stillRelevant = alerted.filter(k => toLocalDay(k.split('|')[0]) >= today);

  const out = [];
  for (const c of clashes) {
    const day = toLocalDay(c.date);
    if (!day || day < today) continue;
    const titles = (c.items || []).map(i => i.title).slice(0, 3).join(', ');
    const n = {
      title: `Clash: ${c.count} deadlines on ${dayLabel(day)}`,
      body:  c.suggestion
        ? `${titles}. Try finishing "${c.suggestion.title}" early.`
        : titles,
      data:  { type: 'clash', date: c.date },
    };
    const warnAt = at(day, 2, 9);
    const key = `${c.date}|${c.count}`;
    if (warnAt > now) {
      out.push({ ...n, date: warnAt });
    } else if (!stillRelevant.includes(key)) {
      // Clash is less than 2 days away and the student hasn't been told yet.
      out.push({ ...n, date: null });
      stillRelevant.push(key);
    }
  }
  await AsyncStorage.setItem(CLASH_ALERTED_KEY, JSON.stringify(stillRelevant));
  return out;
}

function triggerFor(date) {
  const channel = Platform.OS === 'android' ? { channelId: CHANNEL_ID } : {};
  if (!date) {
    return { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: 3, ...channel };
  }
  return { type: Notifications.SchedulableTriggerInputTypes.DATE, date, ...channel };
}

// ── Push registration (course updates) ───────────────────────────────────────
let pushRegistered = false;   // once per app session; the backend upserts anyway

async function registerPushToken() {
  if (pushRegistered) return;
  const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
  if (!projectId) {
    console.warn('Push: no EAS projectId in app.json, skipping push registration');
    pushRegistered = true;
    return;
  }
  try {
    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId });
    await apiFetch('/notifications/push-token', {
      method: 'POST',
      body: JSON.stringify({ token, platform: Platform.OS }),
    });
    await AsyncStorage.setItem(PUSH_TOKEN_KEY, token);
    pushRegistered = true;
  } catch (e) {
    // Typically: Firebase (google-services.json) not set up in this build yet.
    console.warn('Push registration failed:', e.message);
    pushRegistered = true;   // don't retry on every screen load; next app start tries again
  }
}

async function unregisterPushToken() {
  const token = await AsyncStorage.getItem(PUSH_TOKEN_KEY);
  pushRegistered = false;
  lastUnseenCheck = 0;
  if (!token) return;
  try {
    await apiFetch('/notifications/push-token', { method: 'DELETE', body: JSON.stringify({ token }) });
  } catch (_) { /* logged out / offline: the backend drops dead tokens on its own */ }
  await AsyncStorage.removeItem(PUSH_TOKEN_KEY);
}

// Fallback for missed pushes: show any uploads the backend says we haven't announced.
// Throttled, since sync runs on every Home/Tasks visit and this checks every course.
const UNSEEN_CHECK_MS = 2 * 60 * 1000;
let lastUnseenCheck = 0;

async function showUnseenMaterials() {
  if (Date.now() - lastUnseenCheck < UNSEEN_CHECK_MS) return;
  lastUnseenCheck = Date.now();
  const { materials = [] } = await apiFetch('/notifications/unseen-materials', { timeoutMs: 20000 });
  for (const m of materials.slice(0, 5)) {
    await Notifications.scheduleNotificationAsync({
      content: { title: m.title, body: m.body, data: m.data },
      trigger: Platform.OS === 'android' ? { channelId: UPLOADS_CHANNEL_ID } : null,
    });
  }
}

// Call `onOpen(data)` when the user taps a notification — including the one that
// launched the app from closed. Returns an unsubscribe function.
const LAST_TAP_KEY = 'unihub_last_notification_tap';

export function onNotificationTap(onOpen) {
  if (!notificationsSupported) return () => {};

  // Handle each tap once, even if Expo reports the launch tap again on a later start.
  const handle = async (response) => {
    const id = response.notification.request.identifier;
    if (id && id === (await AsyncStorage.getItem(LAST_TAP_KEY))) return;
    if (id) await AsyncStorage.setItem(LAST_TAP_KEY, id);
    // Give the navigator a moment to mount when the tap launched the app.
    setTimeout(() => onOpen(response.notification.request.content.data || {}), 300);
  };

  Notifications.getLastNotificationResponseAsync()
    .then(r => { if (r) handle(r); })
    .catch(() => {});
  const sub = Notifications.addNotificationResponseReceivedListener(r => { handle(r); });
  return () => sub.remove();
}

// ── Public: re-schedule everything ───────────────────────────────────────────
let running = Promise.resolve();

export function syncNotifications() {
  // Serialise calls so overlapping screen loads don't double-schedule.
  running = running.then(doSync).catch(e => console.warn('Notification sync error:', e.message));
  return running;
}

async function doSync() {
  if (!notificationsSupported) return;
  await Notifications.cancelAllScheduledNotificationsAsync();

  const token = await AsyncStorage.getItem('unihub_token');
  const prefs = await getNotificationPrefs();
  if (!token || (!prefs.deadlines && !prefs.clash && !prefs.uploads && !prefs.overdue)) return;
  if (!(await ensurePermission())) return;

  if (prefs.uploads) {
    await registerPushToken();
    await showUnseenMaterials().catch(e => console.warn('Course update check failed:', e.message));
  }

  const now = new Date();
  const horizon = at(now, -LOOKAHEAD_DAYS, 23);
  const [tasksData, clashData, eventsData, times] = await Promise.all([
    prefs.deadlines || prefs.overdue ? apiFetch('/tasks?done=0') : { tasks: [] },
    prefs.clash                      ? apiFetch('/schedule/clash') : { clashes: [] },
    prefs.deadlines ? apiFetch('/schedule/events').catch(() => ({ events: [] })) : { events: [] },
    getReminderSettings(),
  ]);
  const tasks = tasksData.tasks || [];

  const pending = [
    ...(await clashNotifications(clashData.clashes || [], now)),
    ...(prefs.deadlines ? deadlineNotifications(tasks, now, times) : []),
    ...(prefs.deadlines ? academicDateNotifications(eventsData.events || [], now, times) : []),
    ...(prefs.overdue   ? await overdueNotifications(tasks, now)  : []),
  ]
    .filter(n => !n.date || n.date <= horizon)
    .sort((a, b) => (a.date || 0) - (b.date || 0))
    .slice(0, MAX_SCHEDULED);

  for (const n of pending) {
    await Notifications.scheduleNotificationAsync({
      content: { title: n.title, body: n.body, data: n.data },
      trigger: triggerFor(n.date),
    });
  }
}

// On logout: stop this phone getting the old account's pushes, and clear schedules.
export async function clearNotifications() {
  if (!notificationsSupported) return;
  await unregisterPushToken();
  await Notifications.cancelAllScheduledNotificationsAsync();
  await AsyncStorage.removeItem(CLASH_ALERTED_KEY);
  await AsyncStorage.removeItem(OVERDUE_ALERTED_KEY);
}
