import { useState, useCallback } from 'react';
import { useFocusEffect, useLocalSearchParams, router } from 'expo-router';
import {
  View, Text, ScrollView, StyleSheet, TouchableOpacity,
  ActivityIndicator, RefreshControl, Alert, Linking,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as WebBrowser from 'expo-web-browser';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '../constants/Colors';
import { apiFetch } from '../constants/api';
import { API_BASE_URL } from '../constants/Config';
import AssignmentSheet, { assignmentStatus, portalAssignmentId } from '../components/AssignmentSheet';

// Material kinds posted by lecturers on the portal (mock-portal/lecturers.js KINDS).
const KIND_ICON = {
  clp:      { icon: 'clipboard', color: Colors.navy,    label: 'Course Learning Plan' },
  slides:   { icon: 'easel',     color: Colors.accent,  label: 'Slide Notes' },
  tutorial: { icon: 'create',    color: Colors.accent4, label: 'Tutorial / Lab Sheet' },
  other:    { icon: 'document',  color: Colors.muted,   label: 'Document' },
  link:     { icon: 'link',      color: Colors.warn,    label: 'Link' },
};

const fmtDate = (iso) =>
  new Date(iso).toLocaleDateString('en', { day: 'numeric', month: 'short' });

const sectionLabel = (s) => (s === 'general' ? 'General' : `Week ${String(s).replace('week-', '')}`);
const sectionRank  = (s) => (s === 'general' ? 0 : Number(String(s).replace('week-', '')) || 99);
const fileType     = (name) => ((String(name || '').match(/\.([a-z0-9]+)$/i) || [])[1] || 'file').toUpperCase();

// Group materials into portal sections: General first, then Week 1, 2, …
function bySection(materials) {
  const groups = {};
  for (const m of materials) {
    if (!groups[m.section]) groups[m.section] = [];
    groups[m.section].push(m);
  }
  return Object.keys(groups).sort((a, b) => sectionRank(a) - sectionRank(b)).map(s => [s, groups[s]]);
}

export default function CourseScreen() {
  const { code, name } = useLocalSearchParams();
  const [data, setData]             = useState(null);   // { course, materials }
  const [tasks, setTasks]           = useState([]);
  const [loading, setLoading]       = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError]           = useState(null);
  const [subs, setSubs]             = useState(null);   // { [assignmentId]: { submission, can_change, ... } }
  const [openTaskId, setOpenTaskId] = useState(null);

  const load = useCallback(async () => {
    if (!code) return;
    setError(null);
    try {
      const [mat, taskData, subData] = await Promise.all([
        apiFetch(`/portal-link/courses/${encodeURIComponent(code)}/materials`, { timeoutMs: 20000 }),
        apiFetch('/tasks'),
        apiFetch('/portal-link/submissions', { timeoutMs: 20000 }).catch(() => null),   // never block the page
      ]);
      setData(mat);
      setSubs(subData?.submissions || null);
      setTasks((taskData.tasks || []).filter(t => t.course_code === code));
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [code]);

  // Re-fetch on every visit: the same screen is reused for different courses.
  useFocusEffect(useCallback(() => { setLoading(true); setData(null); load(); }, [load]));

  async function openMaterial(m) {
    try {
      if (m.url) {
        await WebBrowser.openBrowserAsync(m.url);
      } else if (m.file_path) {
        // Signed link from the backend; the phone's browser / PDF viewer opens it.
        await Linking.openURL(`${API_BASE_URL}${m.file_path}`);
      }
    } catch (e) {
      Alert.alert('Could not open', e.message);
    }
  }

  const course = data?.course || { code, name };

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backBtn}>
          <Ionicons name="chevron-back" size={22} color={Colors.text} />
        </TouchableOpacity>
        <Text style={styles.headerTitle} numberOfLines={1}>{course.code}</Text>
        <View style={{ width: 36 }} />
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ padding: 22, paddingBottom: 40 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} tintColor={Colors.accent} />}
      >
        {/* Course hero */}
        <View style={styles.hero}>
          <Text style={styles.heroCode}>{course.code}</Text>
          <Text style={styles.heroName}>{course.name}</Text>
          {course.lecturer ? (
            <View style={styles.heroLecturer}>
              <Ionicons name="person-circle" size={16} color="rgba(255,255,255,0.85)" />
              <Text style={styles.heroLecturerText}>{course.lecturer}</Text>
            </View>
          ) : null}
        </View>

        {loading ? (
          <ActivityIndicator color={Colors.accent} style={{ marginTop: 30 }} />
        ) : error ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
            {/not connected|reconnect|expired/i.test(error) && (
              <TouchableOpacity style={styles.connectBtn} onPress={() => router.push('/portal')}>
                <Text style={styles.connectBtnText}>Connect Portal</Text>
              </TouchableOpacity>
            )}
          </View>
        ) : (
          <>
            {/* Course content, by portal section */}
            <Text style={styles.sectionTitle}>Course Content</Text>
            {data.materials.length ? bySection(data.materials).map(([section, items]) => (
              <View key={section} style={styles.weekBlock}>
                <Text style={styles.weekLabel}>{sectionLabel(section)}</Text>
                {items.map(m => {
                  const k = KIND_ICON[m.kind] || KIND_ICON.other;
                  const isLink = !!m.url;
                  return (
                    <TouchableOpacity key={m.id} style={styles.matRow} onPress={() => openMaterial(m)} activeOpacity={0.8}>
                      <View style={[styles.matIcon, { backgroundColor: `${k.color}18` }]}>
                        <Ionicons name={k.icon} size={18} color={k.color} />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.matTitle}>{m.title}</Text>
                        <Text style={styles.matMeta}>
                          {k.label} · {isLink ? 'Link' : fileType(m.original_name)} · {fmtDate(m.uploaded_at)}
                        </Text>
                        {m.notes ? <Text style={styles.matNotes}>{m.notes}</Text> : null}
                      </View>
                      <Ionicons name={isLink ? 'open-outline' : 'download-outline'} size={18} color={Colors.muted} />
                    </TouchableOpacity>
                  );
                })}
              </View>
            )) : <Text style={styles.empty}>Your lecturer hasn't uploaded anything yet.</Text>}

            {/* This course's tasks */}
            <Text style={styles.sectionTitle}>Assignments</Text>
            {tasks.length ? tasks.map(t => {
              const st = assignmentStatus(t, subs?.[portalAssignmentId(t)]);
              const finished = st.icon === 'checkmark-circle';
              return (
                <TouchableOpacity key={t.id} style={styles.taskRow} onPress={() => setOpenTaskId(t.id)} activeOpacity={0.8}>
                  <Ionicons name={st.icon} size={18} color={st.color} />
                  <Text style={[styles.taskTitle, finished && styles.taskDone]} numberOfLines={2}>{t.title}</Text>
                  <Text style={[styles.taskDue, { color: st.color }]}>{st.label}</Text>
                  <Ionicons name="chevron-forward" size={14} color={Colors.muted} />
                </TouchableOpacity>
              );
            }) : <Text style={styles.empty}>No assignments for this course.</Text>}
          </>
        )}
      </ScrollView>

      {openTaskId !== null && (
        <AssignmentSheet
          task={tasks.find(t => t.id === openTaskId)}
          info={subs?.[portalAssignmentId(tasks.find(t => t.id === openTaskId))]}
          portalConnected={!!subs}
          onClose={() => setOpenTaskId(null)}
          onChanged={load}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.bg },

  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 16, paddingVertical: 10,
    borderBottomWidth: 1, borderBottomColor: Colors.border,
  },
  backBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { fontSize: 16, fontWeight: '800', color: Colors.text, flex: 1, textAlign: 'center' },

  hero: { backgroundColor: Colors.navy, borderRadius: 20, padding: 20, marginBottom: 8 },
  heroCode: { fontSize: 12, fontWeight: '800', color: 'rgba(255,255,255,0.75)', letterSpacing: 0.8 },
  heroName: { fontSize: 20, fontWeight: '800', color: 'white', marginTop: 4 },
  heroLecturer: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 10 },
  heroLecturerText: { fontSize: 13, color: 'rgba(255,255,255,0.85)' },

  sectionTitle: {
    fontSize: 11, textTransform: 'uppercase', letterSpacing: 1,
    color: Colors.muted, fontWeight: '800', marginTop: 22, marginBottom: 10,
  },
  empty: { fontSize: 13, color: Colors.muted },

  weekBlock: { marginBottom: 12 },
  weekLabel: { fontSize: 13, fontWeight: '800', color: Colors.text, marginBottom: 8 },
  matRow: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.border,
    borderRadius: 14, padding: 12, marginBottom: 8,
  },
  matIcon:  { width: 38, height: 38, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  matTitle: { fontSize: 14, fontWeight: '600', color: Colors.text },
  matMeta:  { fontSize: 11, color: Colors.muted, marginTop: 2 },
  matNotes: { fontSize: 12, color: Colors.muted, marginTop: 4, lineHeight: 17 },

  taskRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.border,
    borderRadius: 14, padding: 12, marginBottom: 8,
  },
  taskTitle: { flex: 1, fontSize: 14, color: Colors.text },
  taskDone:  { textDecorationLine: 'line-through', color: Colors.muted },
  taskDue:   { fontSize: 12, fontWeight: '700', color: Colors.muted },

  errorBox: { alignItems: 'center', paddingVertical: 30 },
  errorText: { fontSize: 13, color: Colors.muted, textAlign: 'center' },
  connectBtn: { marginTop: 14, backgroundColor: Colors.accent, borderRadius: 12, paddingHorizontal: 20, paddingVertical: 11 },
  connectBtnText: { color: 'white', fontSize: 14, fontWeight: '800' },
});
