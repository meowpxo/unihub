import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView, StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Colors } from '../constants/Colors';
import { apiFetch } from '../constants/api';
import { getGpaTarget, parseGpaTarget, setGpaTarget } from '../constants/goals';
import {
  clearNotifications,
  DEFAULT_REMINDERS,
  describeReminders,
  EARLY_EVERY_CHOICES,
  earlyReminderDays,
  formatHour,
  getNotificationPrefs,
  getReminderSettings,
  MAX_EARLY_DAYS,
  notificationsSupported,
  setNotificationPref,
  setReminderSettings,
} from '../constants/notifications';

const TARGET_CHOICES = ['3.00', '3.33', '3.50', '3.67', '4.00'];

// "[-]  9:00 AM  [+]" stepper used in the Deadline Reminders sheet.
function Stepper({ label, hint, value, min, max, format, onChange }) {
  return (
    <View style={styles.mField}>
      {label ? <Text style={styles.mLabel}>{label}</Text> : null}
      <View style={styles.stepperRow}>
        <TouchableOpacity style={styles.stepBtn} onPress={() => onChange(Math.max(min, value - 1))} activeOpacity={0.7}>
          <Ionicons name="remove" size={20} color={Colors.accent} />
        </TouchableOpacity>
        <Text style={styles.stepValue}>{format(value)}</Text>
        <TouchableOpacity style={styles.stepBtn} onPress={() => onChange(Math.min(max, value + 1))} activeOpacity={0.7}>
          <Ionicons name="add" size={20} color={Colors.accent} />
        </TouchableOpacity>
      </View>
      {hint ? <Text style={styles.stepHint}>{hint}</Text> : null}
    </View>
  );
}

const HourStepper = (props) => <Stepper {...props} min={0} max={23} format={formatHour} />;

// A section title with an on/off switch, e.g. "Day before the deadline  [on]".
function ToggleRow({ label, hint, value, onChange }) {
  return (
    <View style={styles.toggleRow}>
      <View style={{ flex: 1 }}>
        <Text style={styles.mLabel}>{label}</Text>
        {hint ? <Text style={styles.stepHint}>{hint}</Text> : null}
      </View>
      <Switch value={value} onValueChange={onChange} trackColor={{ false: Colors.border, true: Colors.accent }} thumbColor="white" />
    </View>
  );
}

function earlyPreview(s) {
  const days = earlyReminderDays(s);
  if (!days.length) return 'No early reminders';
  return `Reminds you ${days.map(d => `${d}`).join(', ')} days before`;
}

const NOTIF_UNAVAILABLE = 'Not available in Expo Go on Android';

function SettingItem({ icon, iconColor, iconBg, label, sub, hasToggle, toggleVal, onToggle, danger, onPress }) {
  const ic = danger ? Colors.accent3 : (iconColor || Colors.accent);
  const bg = danger ? `${Colors.accent3}20` : (iconBg || `${ic}20`);
  return (
    <TouchableOpacity style={styles.settingItem} activeOpacity={0.7} onPress={onPress}>
      <View style={[styles.settingIconWrap, { backgroundColor: bg }]}>
        <Ionicons name={icon} size={19} color={ic} />
      </View>
      <View style={styles.settingText}>
        <Text style={[styles.settingLabel, danger && { color: Colors.accent3 }]}>{label}</Text>
        {sub ? <Text style={styles.settingSub}>{sub}</Text> : null}
      </View>
      {hasToggle ? (
        <Switch
          value={toggleVal}
          onValueChange={onToggle}
          trackColor={{ false: Colors.border, true: ic }}
          thumbColor="white"
        />
      ) : (
        <Ionicons name="chevron-forward" size={16} color={Colors.muted} />
      )}
    </TouchableOpacity>
  );
}

export default function ProfileScreen() {
  const [user, setUser]       = useState(null);
  const [stats, setStats]     = useState({ upcomingDeadlines: 0, completedTasks: 0 });
  const [cgpa, setCgpa]       = useState(null);
  const [loading, setLoading] = useState(true);
  const [notifs, setNotifs]   = useState(true);
  const [clash, setClash]     = useState(true);
  const [uploads, setUploads] = useState(true);
  const [overdue, setOverdue] = useState(true);
  const [gcal, setGcal]       = useState(null);
  const [times, setTimes]     = useState(DEFAULT_REMINDERS);
  const [showTimes, setShowTimes] = useState(false);
  const [draftTimes, setDraftTimes] = useState(DEFAULT_REMINDERS);
  const [gpaTarget, setGpaTargetState] = useState(null);
  const [showTarget, setShowTarget]   = useState(false);
  const [targetText, setTargetText]   = useState('');

  const load = useCallback(async () => {
    try {
      const token = await AsyncStorage.getItem('unihub_token');
      if (!token) { setLoading(false); return; }

      const raw = await AsyncStorage.getItem('unihub_user');
      if (raw) setUser(JSON.parse(raw));

      const prefs = await getNotificationPrefs();
      setNotifs(prefs.deadlines);
      setClash(prefs.clash);
      setUploads(prefs.uploads);
      setOverdue(prefs.overdue);
      getReminderSettings().then(setTimes);
      getGpaTarget().then(setGpaTargetState);

      const [dashData, gpaData] = await Promise.all([
        apiFetch('/schedule/dashboard'),
        apiFetch('/gpa/summary'),
      ]);
      setStats(dashData.stats);
      setCgpa(gpaData.cgpa);
      apiFetch('/google/status').then(setGcal).catch(() => setGcal(null));
    } catch (e) {
      console.warn('Profile load error:', e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  function toggleNotifPref(name, value, setter) {
    setter(value);
    setNotificationPref(name, value).catch(e => console.warn('Notification pref error:', e.message));
  }

  function openTimes() {
    setDraftTimes(times);
    setShowTimes(true);
  }

  function saveTimes() {
    setTimes(draftTimes);
    setShowTimes(false);
    setReminderSettings(draftTimes).catch(e => console.warn('Reminder settings error:', e.message));
  }

  function openTarget() {
    setTargetText(gpaTarget !== null ? gpaTarget.toFixed(2) : '');
    setShowTarget(true);
  }

  async function saveTarget(clear = false) {
    const value = clear ? null : parseGpaTarget(targetText);
    if (!clear && value === null) {
      return Alert.alert('Invalid target', 'Enter a GPA between 0.01 and 4.00, for example 3.50.');
    }
    await setGpaTarget(value);
    setGpaTargetState(value);
    setShowTarget(false);
  }

  async function handleLogout() {
    Alert.alert('Log Out', 'Are you sure you want to sign out?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Log Out', style: 'destructive',
        onPress: async () => {
          try { await apiFetch('/auth/logout', { method: 'POST' }); } catch {}
          await clearNotifications().catch(() => {});
          await AsyncStorage.removeItem('unihub_token');
          await AsyncStorage.removeItem('unihub_user');
          router.replace('/login');
        },
      },
    ]);
  }

  const initials = user?.name
    ? user.name.split(' ').map(p => p[0]).slice(0, 2).join('')
    : '?';

  if (loading) {
    return (
      <SafeAreaView style={styles.container} edges={['top']}>
        <View style={styles.center}><ActivityIndicator color={Colors.accent} size="large" /></View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: 22, paddingBottom: 30 }}>

        {/* Profile Hero */}
        <View style={styles.profileHero}>
          <View style={styles.heroBanner} />
          <View style={styles.profileAvatar}>
            <Text style={styles.profileAvatarText}>{initials}</Text>
          </View>
          <Text style={styles.profileName}>{user?.name || 'Student'}</Text>
          <Text style={styles.profileId}>{user?.student_id || '—'}  ·  {user?.email || ''}</Text>
          <View style={styles.profileStats}>
            {[
              { val: cgpa !== null ? cgpa.toFixed(2) : '—', label: 'CGPA',      color: Colors.accent },
              { val: String(stats.completedTasks),           label: 'Tasks Done', color: Colors.accent4 },
              { val: String(stats.upcomingDeadlines),        label: 'Due Soon',   color: Colors.warn },
            ].map((s, i) => (
              <View key={i} style={[styles.pstat, i < 2 && styles.pstatBorder]}>
                <Text style={[styles.pstatVal, { color: s.color }]}>{s.val}</Text>
                <Text style={styles.pstatLabel}>{s.label}</Text>
              </View>
            ))}
          </View>
        </View>

        {/* AI Tools */}
        <Text style={styles.groupTitle}>AI Tools</Text>
        <View style={styles.settingsGroup}>
          <SettingItem icon="sparkles" iconColor={Colors.accent2} label="Smart Study Planner" sub="AI schedule around your classes & deadlines"
            onPress={() => router.push('/study-planner')} />
        </View>

        {/* Integrations */}
        <Text style={styles.groupTitle}>Integrations</Text>
        <View style={styles.settingsGroup}>
          <SettingItem icon="school" iconColor={Colors.accent2} label="Student Portal" sub="Connect & sync timetable, grades, assignments"
            onPress={() => router.push('/portal')} />
          <SettingItem icon="document-text" iconColor={Colors.accent} label="PDF Schedule" sub="Upload academic calendar PDF"
            onPress={() => router.push('/pdf-upload')} />
          <SettingItem icon="calendar" iconColor={Colors.accent4} label="Google Calendar"
            sub={gcal?.connected ? `Connected · ${gcal.google_email || 'Google account'}` : 'Not connected'}
            onPress={() => router.push('/google-calendar')} />
        </View>

        {/* Notifications */}
        <Text style={styles.groupTitle}>Notifications</Text>
        <View style={styles.settingsGroup}>
          <SettingItem icon="notifications" iconColor={Colors.warn} label="Deadline Reminders"
            sub={notificationsSupported ? 'Push alerts for upcoming tasks' : NOTIF_UNAVAILABLE}
            hasToggle toggleVal={notifs} onToggle={v => toggleNotifPref('deadlines', v, setNotifs)} />
          <SettingItem icon="alarm" iconColor={Colors.accent3} label="Overdue Alerts"
            sub={notificationsSupported ? 'Remind me when a task is past its deadline' : NOTIF_UNAVAILABLE}
            hasToggle toggleVal={overdue} onToggle={v => toggleNotifPref('overdue', v, setOverdue)} />
          <SettingItem icon="time" iconColor={Colors.warn} label="Reminder Schedule"
            sub={describeReminders(times)}
            onPress={openTimes} />
          <SettingItem icon="flash" iconColor={Colors.accent3} label="Clash Alerts"
            sub={notificationsSupported ? 'Warn when multiple deadlines clash' : NOTIF_UNAVAILABLE}
            hasToggle toggleVal={clash} onToggle={v => toggleNotifPref('clash', v, setClash)} />
          <SettingItem icon="book" iconColor={Colors.accent} label="Course Updates"
            sub={notificationsSupported ? 'When a lecturer posts new material' : NOTIF_UNAVAILABLE}
            hasToggle toggleVal={uploads} onToggle={v => toggleNotifPref('uploads', v, setUploads)} />
        </View>

        {/* Academic goals */}
        <Text style={styles.groupTitle}>Academic Goals</Text>
        <View style={styles.settingsGroup}>
          <SettingItem icon="trophy" iconColor={Colors.amber} label="GPA Target"
            sub={gpaTarget !== null ? `Target ${gpaTarget.toFixed(2)} · see predictions on the GPA tab` : 'Set a goal to get predictions'}
            onPress={openTarget} />
        </View>

        {/* Account */}
        <Text style={styles.groupTitle}>Account</Text>
        <View style={styles.settingsGroup}>
          <SettingItem icon="person" iconColor={Colors.accent2} label="Profile" sub={user?.email || ''}
            onPress={() => router.push('/edit-profile')} />
          <SettingItem icon="lock-closed" iconColor={Colors.teal} label="Change Password" sub="Update your password"
            onPress={() => router.push('/change-password')} />
          <SettingItem icon="log-out" label="Log Out" sub="Sign out of UniHub" danger onPress={handleLogout} />
        </View>

      </ScrollView>

      {/* Deadline Reminders */}
      <Modal visible={showTimes} animationType="slide" transparent onRequestClose={() => setShowTimes(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalCard, { maxHeight: '90%' }]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Reminder Schedule</Text>
              <TouchableOpacity onPress={() => setShowTimes(false)}><Ionicons name="close" size={22} color={Colors.muted} /></TouchableOpacity>
            </View>
            <ScrollView showsVerticalScrollIndicator={false}>
              {/* Early reminders */}
              <ToggleRow label="Early reminders" hint="Remind me in the days leading up to a deadline"
                value={draftTimes.earlyDays >= 2}
                onChange={on => setDraftTimes(t => ({ ...t, earlyDays: on ? Math.max(DEFAULT_REMINDERS.earlyDays, 2) : 0 }))} />
              {draftTimes.earlyDays >= 2 && (
                <View style={styles.subSection}>
                  <Stepper label="Start reminding" min={2} max={MAX_EARLY_DAYS}
                    value={draftTimes.earlyDays} format={d => `${d} days before`}
                    onChange={d => setDraftTimes(t => ({ ...t, earlyDays: d }))} />
                  <Text style={styles.mLabel}>How often</Text>
                  <View style={styles.chipRow}>
                    {EARLY_EVERY_CHOICES.map(c => {
                      const active = draftTimes.earlyEvery === c.value;
                      return (
                        <TouchableOpacity key={c.value} style={[styles.chip, active && styles.chipActive]}
                          onPress={() => setDraftTimes(t => ({ ...t, earlyEvery: c.value }))} activeOpacity={0.7}>
                          <Text style={[styles.chipText, active && styles.chipTextActive]}>{c.label}</Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                  <HourStepper label="At" value={draftTimes.earlyHour}
                    onChange={h => setDraftTimes(t => ({ ...t, earlyHour: h }))} hint={earlyPreview(draftTimes)} />
                </View>
              )}

              {/* Day before */}
              <ToggleRow label="Day before the deadline" hint="Sends “Due tomorrow”"
                value={draftTimes.dayBefore} onChange={on => setDraftTimes(t => ({ ...t, dayBefore: on }))} />
              {draftTimes.dayBefore && (
                <View style={styles.subSection}>
                  <HourStepper value={draftTimes.beforeHour} onChange={h => setDraftTimes(t => ({ ...t, beforeHour: h }))} />
                </View>
              )}

              {/* Due day */}
              <ToggleRow label="On the deadline day" hint="Sends “Due today”"
                value={draftTimes.dueDay} onChange={on => setDraftTimes(t => ({ ...t, dueDay: on }))} />
              {draftTimes.dueDay && (
                <View style={styles.subSection}>
                  <HourStepper value={draftTimes.dueHour} onChange={h => setDraftTimes(t => ({ ...t, dueHour: h }))} />
                </View>
              )}

              <TouchableOpacity style={styles.saveBtn} onPress={saveTimes} activeOpacity={0.85}>
                <Text style={styles.saveBtnText}>Save Reminders</Text>
              </TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* GPA Target */}
      <Modal visible={showTarget} animationType="slide" transparent onRequestClose={() => setShowTarget(false)}>
        <KeyboardAvoidingView style={styles.modalOverlay} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>GPA Target</Text>
              <TouchableOpacity onPress={() => setShowTarget(false)}><Ionicons name="close" size={22} color={Colors.muted} /></TouchableOpacity>
            </View>
            <View style={styles.mField}>
              <Text style={styles.mLabel}>Target GPA (0.01 – 4.00)</Text>
              <TextInput
                style={styles.mInput} placeholder="3.50" placeholderTextColor={Colors.muted}
                keyboardType="decimal-pad" value={targetText} onChangeText={setTargetText}
              />
            </View>
            <View style={styles.chipRow}>
              {TARGET_CHOICES.map(v => (
                <TouchableOpacity key={v} style={[styles.chip, targetText === v && styles.chipActive]}
                  onPress={() => setTargetText(v)} activeOpacity={0.7}>
                  <Text style={[styles.chipText, targetText === v && styles.chipTextActive]}>{v}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <TouchableOpacity style={styles.saveBtn} onPress={() => saveTarget(false)} activeOpacity={0.85}>
              <Text style={styles.saveBtnText}>Save Target</Text>
            </TouchableOpacity>
            {gpaTarget !== null && (
              <TouchableOpacity style={styles.clearBtn} onPress={() => saveTarget(true)} activeOpacity={0.7}>
                <Text style={styles.clearBtnText}>Remove target</Text>
              </TouchableOpacity>
            )}
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },

  profileHero: {
    backgroundColor: 'white', borderWidth: 1, borderColor: Colors.border,
    borderRadius: 24, marginBottom: 24, alignItems: 'center',
    overflow: 'hidden', paddingBottom: 20,
  },
  heroBanner: { height: 70, width: '100%', backgroundColor: Colors.accent2, opacity: 0.3 },
  profileAvatar: {
    width: 72, height: 72, borderRadius: 22,
    backgroundColor: Colors.accent2,
    alignItems: 'center', justifyContent: 'center',
    marginTop: -36,
    shadowColor: Colors.accent, shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.3, shadowRadius: 16, elevation: 8,
  },
  profileAvatarText: { fontSize: 28, fontWeight: '800', color: 'white' },
  profileName: { fontSize: 18, fontWeight: '800', color: Colors.text, marginTop: 12 },
  profileId: { fontSize: 12, color: Colors.muted, marginTop: 4 },
  profileStats: { flexDirection: 'row', marginTop: 16, width: '100%' },
  pstat: { flex: 1, alignItems: 'center', paddingVertical: 10 },
  pstatBorder: { borderRightWidth: 1, borderRightColor: Colors.border },
  pstatVal: { fontSize: 20, fontWeight: '800' },
  pstatLabel: { fontSize: 10, color: Colors.muted, textTransform: 'uppercase', letterSpacing: 0.6, marginTop: 2 },

  groupTitle: {
    fontSize: 11, textTransform: 'uppercase', letterSpacing: 1,
    color: Colors.muted, fontWeight: '700', marginBottom: 10,
  },
  settingsGroup: { marginBottom: 24, gap: 8 },
  settingItem: {
    backgroundColor: 'white', borderWidth: 1, borderColor: Colors.border,
    borderRadius: 14, padding: 14, flexDirection: 'row',
    alignItems: 'center', gap: 14,
  },
  settingIconWrap: {
    width: 38, height: 38, borderRadius: 12,
    alignItems: 'center', justifyContent: 'center',
  },
  settingText: { flex: 1 },
  settingLabel: { fontSize: 14, fontWeight: '500', color: Colors.text },
  settingSub: { fontSize: 12, color: Colors.muted, marginTop: 2 },
  settingArrow: { fontSize: 20, color: Colors.muted },

  modalOverlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.5)' },
  modalCard: {
    backgroundColor: Colors.surface, borderTopLeftRadius: 28, borderTopRightRadius: 28,
    padding: 24, paddingBottom: 32,
  },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 },
  modalTitle: { fontSize: 18, fontWeight: '800', color: Colors.text, flex: 1 },

  mField: { marginBottom: 16 },
  mLabel: { fontSize: 11, fontWeight: '700', color: Colors.text, textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 8 },
  mInput: {
    backgroundColor: Colors.bg, borderWidth: 1, borderColor: Colors.border,
    borderRadius: 12, paddingHorizontal: 14, height: 46, fontSize: 14, color: Colors.text,
  },

  stepperRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  stepBtn: {
    width: 44, height: 44, borderRadius: 14, borderWidth: 1, borderColor: Colors.border,
    backgroundColor: Colors.bg, alignItems: 'center', justifyContent: 'center',
  },
  stepValue: { flex: 1, textAlign: 'center', fontSize: 20, fontWeight: '800', color: Colors.text },
  stepHint: { fontSize: 11, color: Colors.muted, marginTop: 6 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 12 },
  subSection: { paddingLeft: 12, borderLeftWidth: 2, borderLeftColor: Colors.border, marginBottom: 12 },

  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8 },
  chip: { paddingVertical: 7, paddingHorizontal: 14, borderRadius: 99, borderWidth: 1, borderColor: Colors.border, backgroundColor: Colors.bg },
  chipActive: { backgroundColor: Colors.accent, borderColor: Colors.accent },
  chipText: { fontSize: 12, fontWeight: '600', color: Colors.muted },
  chipTextActive: { color: 'white' },

  saveBtn: {
    backgroundColor: Colors.accent, borderRadius: 14, height: 52,
    alignItems: 'center', justifyContent: 'center', marginTop: 8,
  },
  saveBtnText: { color: 'white', fontSize: 16, fontWeight: '800' },
  clearBtn: { alignItems: 'center', paddingVertical: 14 },
  clearBtnText: { fontSize: 13, fontWeight: '700', color: Colors.accent3 },
});
