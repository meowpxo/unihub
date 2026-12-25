import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator, Alert, KeyboardAvoidingView,
  Modal,
  Platform, RefreshControl,
  ScrollView, StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Colors } from '../constants/Colors';
import { apiFetch } from '../constants/api';
import { syncNotifications } from '../constants/notifications';
import { syncPortal, useNewAssignments } from '../constants/portalSync';

const FILTERS       = ['All', 'assignment', 'lab', 'study', 'fyp', 'quiz', 'personal', 'other'];
const FILTER_LABELS = { All: 'All', assignment: 'Assignment', lab: 'Lab', study: 'Study', fyp: 'FYP', quiz: 'Quiz', personal: 'Personal', other: 'Other' };
const PRI_COLORS    = { High: Colors.accent3, Med: Colors.warn, Low: Colors.accent4 };
const TYPE_COLORS   = { assignment: Colors.accent, lab: Colors.accent2, study: Colors.accent4, fyp: Colors.accent3, quiz: Colors.warn, personal: Colors.purple, other: Colors.muted };
const PRIORITIES    = ['High', 'Med', 'Low'];
const TASK_TYPES    = ['assignment', 'lab', 'study', 'fyp', 'quiz', 'personal', 'other'];

const EMPTY_FORM = {
  title: '', course: '', course_code: '',
  task_type: 'assignment', priority: 'Med', due_date: '',
};

// The API sends dates as timestamps; the form wants the local day as YYYY-MM-DD.
function toYmd(value) {
  if (!value) return '';
  const s = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  if (isNaN(d)) return '';
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// Courses from the student portal; tapping one opens its materials page.
function CoursesList({ courses, pendingByCode, notConnected, error }) {
  if (notConnected) {
    return (
      <View style={styles.emptyBox}>
        <View style={[styles.emptyIconWrap, { backgroundColor: `${Colors.accent}18` }]}>
          <Ionicons name="school" size={34} color={Colors.accent} />
        </View>
        <Text style={styles.emptyText}>Connect your student portal</Text>
        <Text style={styles.emptyHint}>Your courses and lecturer uploads come from the portal.</Text>
        <TouchableOpacity style={styles.connectBtn} onPress={() => router.push('/portal')} activeOpacity={0.8}>
          <Text style={styles.connectBtnText}>Connect Portal</Text>
        </TouchableOpacity>
      </View>
    );
  }
  if (error) {
    return (
      <View style={styles.emptyBox}>
        <Text style={styles.emptyText}>Couldn't load your courses</Text>
        <Text style={[styles.emptyHint, { textAlign: 'center', paddingHorizontal: 30 }]}>{error}</Text>
      </View>
    );
  }
  if (!courses.length) {
    return (
      <View style={styles.emptyBox}>
        <Text style={styles.emptyText}>No courses found</Text>
      </View>
    );
  }
  return (
    <View style={styles.taskList}>
      {courses.map(c => {
        const pending = pendingByCode[c.code] || 0;
        return (
          <TouchableOpacity
            key={c.code} style={styles.courseCard} activeOpacity={0.8}
            onPress={() => router.push({ pathname: '/course', params: { code: c.code, name: c.name } })}
          >
            <View style={styles.courseIcon}>
              <Ionicons name="book" size={20} color={Colors.accent} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.courseCode}>{c.code}</Text>
              <Text style={styles.courseName} numberOfLines={2}>{c.name}</Text>
              <Text style={styles.courseLecturer}>{c.lecturer}</Text>
              <View style={styles.courseFooter}>
                <View style={styles.progressTrack}>
                  <View style={[styles.progressFill, { width: `${Math.min(100, c.progress || 0)}%` }]} />
                </View>
                <Text style={styles.courseProgress}>{c.progress ?? 0}%</Text>
                {pending > 0 && (
                  <View style={styles.pendingBadge}>
                    <Text style={styles.pendingBadgeText}>{pending} due</Text>
                  </View>
                )}
              </View>
            </View>
            <Ionicons name="chevron-forward" size={18} color={Colors.muted} />
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

export default function TasksScreen() {
  const [view, setView]             = useState('tasks');   // 'tasks' | 'courses'
  const [courses, setCourses]       = useState([]);
  const [pendingByCode, setPendingByCode] = useState({});
  const [coursesState, setCoursesState]   = useState({ loading: false, notConnected: false, error: null });
  const [filter, setFilter]         = useState('All');
  const [tasks, setTasks]           = useState([]);
  const [loading, setLoading]       = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [showModal, setShowModal]   = useState(false);
  const [saving, setSaving]         = useState(false);
  const [syncing, setSyncing]       = useState(false);
  const [syncStatus, setSyncStatus] = useState(null); // { count, last_sync, isDummy }

  const [form, setForm] = useState(EMPTY_FORM);
  const [editing, setEditing] = useState(null);   // the task being edited, or null when adding

  const load = useCallback(async () => {
    try {
      const params = filter !== 'All' ? `?type=${filter}` : '';
      const data = await apiFetch(`/tasks${params}`);
      setTasks(data.tasks || []);
      syncNotifications();
    } catch (e) {
      console.warn('Tasks load error:', e.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [filter]);

  const loadSyncStatus = useCallback(async () => {
    try {
      const data = await apiFetch('/moodle/status');
      setSyncStatus(data);
    } catch (_) {}
  }, []);

  // Courses are read live from the portal each time, so lecturer uploads show up
  // without a sync. Pending task counts come from the student's own tasks.
  const loadCourses = useCallback(async () => {
    setCoursesState(s => ({ ...s, loading: true, error: null }));
    try {
      const [courseData, taskData] = await Promise.all([
        apiFetch('/portal-link/courses', { timeoutMs: 20000 }),
        apiFetch('/tasks?done=0'),
      ]);
      const counts = {};
      for (const t of taskData.tasks || []) {
        if (t.course_code) counts[t.course_code] = (counts[t.course_code] || 0) + 1;
      }
      setCourses(courseData.courses || []);
      setPendingByCode(counts);
      setCoursesState({ loading: false, notConnected: false, error: null });
    } catch (e) {
      const notConnected = /not connected|reconnect|expired/i.test(e.message);
      setCoursesState({ loading: false, notConnected, error: notConnected ? null : e.message });
    } finally {
      setRefreshing(false);
    }
  }, []);
  useFocusEffect(useCallback(() => {
    load(); loadSyncStatus();
    if (view === 'courses') loadCourses();
  }, [load, loadSyncStatus, loadCourses, view]));
  useNewAssignments(useCallback(() => { load(); loadSyncStatus(); }, [load, loadSyncStatus]));


  const onRefresh = useCallback(() => {
    setRefreshing(true);
    if (view === 'courses') loadCourses(); else load();
  }, [load, loadCourses, view]);

  async function handlePortalSync() {
    setSyncing(true);
    if (await syncPortal()) { load(); loadSyncStatus(); if (view === 'courses') loadCourses(); }
    setSyncing(false);
  }

  async function handleToggle(id) {
    setTasks(ts => ts.map(t => t.id === id ? { ...t, is_done: t.is_done ? 0 : 1 } : t));
    try {
      await apiFetch(`/tasks/${id}/toggle`, { method: 'PATCH' });
      syncNotifications();
    } catch (_) { load(); }
  }

  async function handleDelete(id, source) {
    const isMoodle = source === 'moodle';
    Alert.alert(
      'Delete Task',
      isMoodle
        ? 'This task is synced from your student portal. It will come back on the next sync if it is still on the portal. Continue?'
        : 'Remove this task?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete', style: 'destructive',
          onPress: async () => {
            try {
              await apiFetch(`/tasks/${id}`, { method: 'DELETE' });
              setTasks(ts => ts.filter(t => t.id !== id));
              syncNotifications();
            } catch (e) { Alert.alert('Error', e.message); }
          },
        },
      ]
    );
  }

  function openCreate() {
    setEditing(null);
    setForm(EMPTY_FORM);
    setShowModal(true);
  }

  function openEdit(t) {
    setEditing(t);
    setForm({
      title:       t.title || '',
      course:      t.course || '',
      course_code: t.course_code || '',
      task_type:   TASK_TYPES.includes(t.task_type) ? t.task_type : 'other',
      priority:    PRIORITIES.includes(t.priority) ? t.priority : 'Med',
      due_date:    toYmd(t.due_date),
    });
    setShowModal(true);
  }

  async function handleSave() {
    if (!form.title.trim()) return Alert.alert('Required', 'Task title is required.');
    const due = form.due_date.trim();
    if (due && (!/^\d{4}-\d{2}-\d{2}$/.test(due) || isNaN(new Date(`${due}T00:00:00`)))) {
      return Alert.alert('Invalid date', 'Use the format YYYY-MM-DD, for example 2026-05-30.');
    }
    setSaving(true);
    try {
      const body = {
        title:       form.title.trim(),
        course:      form.course.trim() || null,
        course_code: form.course_code.trim() || null,
        task_type:   form.task_type,
        priority:    form.priority,
        due_date:    due || null,
      };
      if (editing) {
        // The update replaces every field, so send the existing notes back unchanged.
        await apiFetch(`/tasks/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify({ ...body, notes: editing.notes || null }),
        });
      } else {
        await apiFetch('/tasks', { method: 'POST', body: JSON.stringify(body) });
      }
      setShowModal(false);
      setEditing(null);
      setForm(EMPTY_FORM);
      load();
    } catch (e) { Alert.alert('Error', e.message); }
    finally { setSaving(false); }
  }

  function setField(k, v) { setForm(f => ({ ...f, [k]: v })); }

  function formatLastSync(iso) {
    if (!iso) return null;
    const d = new Date(iso);
    return d.toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit' }) +
      ' · ' + d.toLocaleDateString('en', { month: 'short', day: 'numeric' });
  }

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 100 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={Colors.accent} />}
      >
        {/* Header */}
        <View style={styles.header}>
          <Text style={styles.title}>Tasks</Text>
          <TouchableOpacity
            style={[styles.syncBtn, syncing && { opacity: 0.6 }]}
            onPress={handlePortalSync} disabled={syncing} activeOpacity={0.8}
          >
            {syncing
              ? <ActivityIndicator color="white" size="small" />
              : <><Ionicons name="refresh" size={15} color="white" /><Text style={[styles.syncBtnText, { marginLeft: 6 }]}>Sync Portal</Text></>
            }
          </TouchableOpacity>
        </View>

        {/* Tasks / Courses switch */}
        <View style={styles.segment}>
          {[['tasks', 'Tasks', 'checkmark-done'], ['courses', 'Courses', 'book']].map(([key, label, icon]) => (
            <TouchableOpacity
              key={key} style={[styles.segmentBtn, view === key && styles.segmentBtnActive]}
              onPress={() => setView(key)} activeOpacity={0.8}
            >
              <Ionicons name={icon} size={15} color={view === key ? 'white' : Colors.muted} />
              <Text style={[styles.segmentText, view === key && styles.segmentTextActive]}>{label}</Text>
            </TouchableOpacity>
          ))}
        </View>

        {view === 'courses' ? (
          coursesState.loading && !courses.length
            ? <ActivityIndicator color={Colors.accent} style={{ marginTop: 40 }} />
            : <CoursesList courses={courses} pendingByCode={pendingByCode}
                notConnected={coursesState.notConnected} error={coursesState.error} />
        ) : (<>
        {/* Sync status bar */}
        {syncStatus?.last_sync && (
          <View style={styles.syncBar}>
            <View style={[styles.syncDot, { backgroundColor: Colors.accent4 }]} />
            <Text style={styles.syncBarText}>
              {syncStatus.count} portal task{syncStatus.count !== 1 ? 's' : ''} · Last sync {formatLastSync(syncStatus.last_sync)}
            </Text>
          </View>
        )}

        {/* Filters */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
          {FILTERS.map(f => (
            <TouchableOpacity
              key={f}
              style={[styles.filterChip, filter === f && styles.filterChipActive]}
              onPress={() => setFilter(f)} activeOpacity={0.7}
            >
              <Text style={[styles.filterText, filter === f && styles.filterTextActive]}>
                {FILTER_LABELS[f]}
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>

        {/* Task List */}
        {loading ? (
          <ActivityIndicator color={Colors.accent} style={{ marginTop: 40 }} />
        ) : tasks.length === 0 ? (
          <View style={styles.emptyBox}>
            <View style={{ width: 72, height: 72, borderRadius: 22, backgroundColor: `${Colors.accent3}20`, alignItems: 'center', justifyContent: 'center', marginBottom: 14 }}>
              <Ionicons name="clipboard" size={34} color={Colors.accent3} />
            </View>
            <Text style={styles.emptyText}>No tasks yet</Text>
            <Text style={styles.emptyHint}>Sync your portal or tap + to add tasks</Text>
          </View>
        ) : (
          <View style={styles.taskList}>
            {tasks.map(t => {
              const typeColor = TYPE_COLORS[t.task_type] || Colors.accent;
              const isMoodle  = t.source === 'moodle';
              return (
                <TouchableOpacity
                  key={t.id} style={styles.taskCard}
                  onPress={() => openEdit(t)}
                  onLongPress={() => handleDelete(t.id, t.source)} activeOpacity={0.8}
                >
                  <TouchableOpacity
                    style={[styles.check, t.is_done && styles.checkDone]}
                    onPress={() => handleToggle(t.id)} activeOpacity={0.7}
                  >
                    {!!t.is_done && <Ionicons name="checkmark" size={14} color="white" />}
                  </TouchableOpacity>

                  <View style={styles.taskBody}>
                    <View style={styles.taskTitleRow}>
                      <Text style={[styles.taskTitle, t.is_done && styles.taskDone]} numberOfLines={2}>
                        {t.title}
                      </Text>
                      {isMoodle && (
                        <View style={styles.moodleBadge}>
                          <Text style={styles.moodleBadgeText}>Portal</Text>
                        </View>
                      )}
                    </View>
                    <View style={styles.taskMeta}>
                      {t.course_code && (
                        <View style={[styles.courseTag, { backgroundColor: `${typeColor}22` }]}>
                          <Text style={[styles.courseTagText, { color: typeColor }]}>{t.course_code}</Text>
                        </View>
                      )}
                      {t.due_date && (
                        <Text style={styles.taskDue}>
                          Due {new Date(t.due_date).toLocaleDateString('en', { month: 'short', day: 'numeric' })}
                        </Text>
                      )}
                      <Text style={[styles.taskPri, { color: PRI_COLORS[t.priority] ?? Colors.muted }]}>
                        {t.priority}
                      </Text>
                    </View>
                    {t.notes && t.moodle_id?.startsWith('portal_L') ? (
                      <Text style={styles.taskNotes} numberOfLines={4}>{t.notes}</Text>
                    ) : null}
                  </View>
                </TouchableOpacity>
              );
            })}
          </View>
        )}
        </>)}
      </ScrollView>

      {/* FAB */}
      {view === 'tasks' && (
        <TouchableOpacity style={styles.fab} onPress={openCreate} activeOpacity={0.85}>
          <Ionicons name="add" size={28} color="white" />
        </TouchableOpacity>
      )}

      {/* Add Task Modal */}
      <Modal visible={showModal} animationType="slide" transparent onRequestClose={() => setShowModal(false)}>
        <KeyboardAvoidingView style={styles.modalOverlay} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{editing ? 'Edit Task' : 'New Task'}</Text>
              <TouchableOpacity onPress={() => setShowModal(false)}><Ionicons name="close" size={22} color={Colors.muted} /></TouchableOpacity>
            </View>

            <ScrollView showsVerticalScrollIndicator={false}>
              {editing?.source === 'moodle' && (
                <Text style={styles.editNote}>
                  Synced from your student portal, so the next portal sync may overwrite your changes.
                </Text>
              )}
              <View style={styles.mField}>
                <Text style={styles.mLabel}>Task Title *</Text>
                <TextInput style={styles.mInput} placeholder="e.g. Assignment 2 – Dynamic Programming"
                  placeholderTextColor={Colors.muted} value={form.title} onChangeText={v => setField('title', v)} />
              </View>

              <View style={styles.mRow}>
                <View style={[styles.mField, { flex: 1 }]}>
                  <Text style={styles.mLabel}>Course Name</Text>
                  <TextInput style={styles.mInput} placeholder="Algorithms" placeholderTextColor={Colors.muted}
                    value={form.course} onChangeText={v => setField('course', v)} />
                </View>
                <View style={{ width: 12 }} />
                <View style={[styles.mField, { flex: 1 }]}>
                  <Text style={styles.mLabel}>Course Code</Text>
                  <TextInput style={styles.mInput} placeholder="CSC3534" placeholderTextColor={Colors.muted}
                    autoCapitalize="characters" value={form.course_code} onChangeText={v => setField('course_code', v)} />
                </View>
              </View>

              <View style={styles.mField}>
                <Text style={styles.mLabel}>Due Date (YYYY-MM-DD)</Text>
                <TextInput style={styles.mInput} placeholder="2026-05-30" placeholderTextColor={Colors.muted}
                  value={form.due_date} onChangeText={v => setField('due_date', v)} />
              </View>

              <View style={styles.mField}>
                <Text style={styles.mLabel}>Type</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingVertical: 4 }}>
                  {TASK_TYPES.map(t => (
                    <TouchableOpacity key={t}
                      style={[styles.chip, form.task_type === t && styles.chipActive]}
                      onPress={() => setField('task_type', t)}
                    >
                      <Text style={[styles.chipText, form.task_type === t && styles.chipTextActive]}>
                        {FILTER_LABELS[t]}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              </View>

              <View style={styles.mField}>
                <Text style={styles.mLabel}>Priority</Text>
                <View style={styles.priRow}>
                  {PRIORITIES.map(p => (
                    <TouchableOpacity key={p}
                      style={[styles.priBtn, form.priority === p && { backgroundColor: PRI_COLORS[p], borderColor: PRI_COLORS[p] }]}
                      onPress={() => setField('priority', p)}
                    >
                      <Text style={[styles.priBtnText, form.priority === p && { color: 'white' }]}>{p}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>

              <TouchableOpacity style={[styles.saveBtn, saving && { opacity: 0.6 }]} onPress={handleSave} disabled={saving}>
                {saving ? <ActivityIndicator color="white" /> : <Text style={styles.saveBtnText}>{editing ? 'Save Changes' : 'Add Task'}</Text>}
              </TouchableOpacity>
              {editing && (
                <TouchableOpacity
                  style={styles.deleteBtn} activeOpacity={0.7}
                  onPress={() => { setShowModal(false); handleDelete(editing.id, editing.source); }}
                >
                  <Text style={styles.deleteBtnText}>Delete Task</Text>
                </TouchableOpacity>
              )}
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.bg },

  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 22, paddingTop: 18, paddingBottom: 10,
  },
  title: { fontSize: 28, fontWeight: '800', color: Colors.text },
  syncBtn: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: Colors.accent2, borderRadius: 12,
    paddingHorizontal: 14, paddingVertical: 8,
  },
  syncBtnText: { color: 'white', fontSize: 13, fontWeight: '700' },

  syncBar: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    marginHorizontal: 22, marginBottom: 10,
    backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.border,
    borderRadius: 10, paddingHorizontal: 12, paddingVertical: 7,
  },
  syncDot:     { width: 7, height: 7, borderRadius: 99 },
  syncBarText: { fontSize: 11, color: Colors.muted, flex: 1 },

  filterRow: { paddingHorizontal: 22, gap: 8, paddingBottom: 12 },
  filterChip: {
    paddingVertical: 6, paddingHorizontal: 16, borderRadius: 99,
    borderWidth: 1, borderColor: Colors.border, backgroundColor: Colors.surface,
  },
  filterChipActive: { backgroundColor: Colors.accent, borderColor: Colors.accent },
  filterText:       { fontSize: 12, fontWeight: '500', color: Colors.muted },
  filterTextActive: { color: 'white' },

  segment: {
    flexDirection: 'row', marginHorizontal: 22, marginBottom: 14, padding: 4, gap: 4,
    backgroundColor: Colors.surface2, borderRadius: 14,
  },
  segmentBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    paddingVertical: 9, borderRadius: 11,
  },
  segmentBtnActive:  { backgroundColor: Colors.accent },
  segmentText:       { fontSize: 13, fontWeight: '700', color: Colors.muted },
  segmentTextActive: { color: 'white' },

  courseCard: {
    backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.border,
    borderRadius: 18, padding: 16, flexDirection: 'row', gap: 14, alignItems: 'center',
  },
  courseIcon: {
    width: 42, height: 42, borderRadius: 13, backgroundColor: `${Colors.accent}18`,
    alignItems: 'center', justifyContent: 'center', alignSelf: 'flex-start',
  },
  courseCode:     { fontSize: 11, fontWeight: '800', color: Colors.accent, letterSpacing: 0.5 },
  courseName:     { fontSize: 15, fontWeight: '700', color: Colors.text, marginTop: 2 },
  courseLecturer: { fontSize: 12, color: Colors.muted, marginTop: 2 },
  courseFooter:   { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 },
  progressTrack:  { flex: 1, height: 6, backgroundColor: Colors.surface2, borderRadius: 99, overflow: 'hidden' },
  progressFill:   { height: '100%', backgroundColor: Colors.accent4, borderRadius: 99 },
  courseProgress: { fontSize: 11, fontWeight: '700', color: Colors.muted },
  pendingBadge:   { backgroundColor: `${Colors.warn}1f`, borderRadius: 99, paddingHorizontal: 8, paddingVertical: 2 },
  pendingBadgeText: { fontSize: 10, fontWeight: '800', color: Colors.warn },

  emptyIconWrap: { width: 72, height: 72, borderRadius: 22, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  connectBtn:     { marginTop: 16, backgroundColor: Colors.accent, borderRadius: 12, paddingHorizontal: 20, paddingVertical: 11 },
  connectBtnText: { color: 'white', fontSize: 14, fontWeight: '800' },

  emptyBox: { alignItems: 'center', paddingVertical: 60 },
  emptyIcon: { fontSize: 40, marginBottom: 12 },
  emptyText: { fontSize: 15, fontWeight: '600', color: Colors.text, marginBottom: 4 },
  emptyHint: { fontSize: 12, color: Colors.muted },

  taskList: { paddingHorizontal: 22, gap: 10 },
  taskCard: {
    backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.border,
    borderRadius: 18, padding: 16, flexDirection: 'row', gap: 14, alignItems: 'flex-start',
  },
  check: {
    width: 22, height: 22, borderRadius: 8,
    borderWidth: 2, borderColor: Colors.border,
    alignItems: 'center', justifyContent: 'center', marginTop: 1,
  },
  checkDone: { backgroundColor: Colors.accent4, borderColor: Colors.accent4 },
  checkMark: { color: Colors.bg, fontSize: 13, fontWeight: '800' },

  taskBody: { flex: 1 },
  taskTitleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginBottom: 6 },
  taskTitle:    { flex: 1, fontSize: 14, fontWeight: '500', color: Colors.text },
  taskDone:     { textDecorationLine: 'line-through', color: Colors.muted },

  moodleBadge: {
    backgroundColor: `${Colors.accent2}22`, borderRadius: 6,
    paddingHorizontal: 6, paddingVertical: 2, alignSelf: 'flex-start',
  },
  moodleBadgeText: { fontSize: 9, fontWeight: '800', color: Colors.accent2, textTransform: 'uppercase', letterSpacing: 0.5 },

  taskMeta:      { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  courseTag:     { paddingVertical: 3, paddingHorizontal: 8, borderRadius: 99 },
  courseTagText: { fontSize: 10, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 },
  taskDue:       { fontSize: 11, color: Colors.muted },
  taskNotes:     { fontSize: 12, color: Colors.muted, lineHeight: 17, marginTop: 6 },
  taskPri:       { fontSize: 10, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.6, marginLeft: 'auto' },

  fab: {
    position: 'absolute', bottom: 20, right: 24,
    width: 56, height: 56, borderRadius: 18,
    backgroundColor: Colors.accent,
    alignItems: 'center', justifyContent: 'center',
    shadowColor: Colors.accent, shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.4, shadowRadius: 16, elevation: 10,
  },
  fabText: { color: 'white', fontSize: 28, fontWeight: '300', marginTop: -2 },

  modalOverlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.5)' },
  modalCard: {
    backgroundColor: Colors.surface, borderTopLeftRadius: 28, borderTopRightRadius: 28,
    padding: 24, maxHeight: '90%',
  },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 },
  modalTitle:  { fontSize: 20, fontWeight: '800', color: Colors.text },
  modalClose:  { fontSize: 18, color: Colors.muted, padding: 4 },

  mField: { marginBottom: 16 },
  mRow:   { flexDirection: 'row' },
  mLabel: { fontSize: 11, fontWeight: '700', color: Colors.text, textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 8 },
  mInput: {
    backgroundColor: Colors.bg, borderWidth: 1, borderColor: Colors.border,
    borderRadius: 12, paddingHorizontal: 14, height: 46, fontSize: 14, color: Colors.text,
  },

  chip:         { paddingVertical: 7, paddingHorizontal: 14, borderRadius: 99, borderWidth: 1, borderColor: Colors.border, backgroundColor: Colors.bg },
  chipActive:   { backgroundColor: Colors.accent, borderColor: Colors.accent },
  chipText:     { fontSize: 12, fontWeight: '600', color: Colors.muted },
  chipTextActive: { color: 'white' },

  priRow: { flexDirection: 'row', gap: 10 },
  priBtn: { flex: 1, height: 40, borderRadius: 10, borderWidth: 1.5, borderColor: Colors.border, alignItems: 'center', justifyContent: 'center' },
  priBtnText: { fontSize: 13, fontWeight: '700', color: Colors.muted },

  saveBtn:     { backgroundColor: Colors.accent, borderRadius: 14, height: 52, alignItems: 'center', justifyContent: 'center', marginTop: 4, marginBottom: 8 },
  saveBtnText: { color: 'white', fontSize: 16, fontWeight: '800' },
  deleteBtn:     { alignItems: 'center', paddingVertical: 12, marginBottom: 8 },
  deleteBtnText: { color: Colors.accent3, fontSize: 14, fontWeight: '700' },
  editNote: {
    fontSize: 12, color: Colors.warn, backgroundColor: `${Colors.warn}14`,
    borderRadius: 10, padding: 10, marginBottom: 14, lineHeight: 17,
  },
});
