import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator, Alert, KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView, StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Colors } from '../constants/Colors';
import { apiFetch } from '../constants/api';
import { getGpaTarget, parseGpaTarget, setGpaTarget } from '../constants/goals';

const TARGET_CHOICES = ['3.00', '3.33', '3.50', '3.67', '4.00'];

const COURSE_COLORS = [Colors.accent, Colors.purple, Colors.teal ?? '#4ecdc4', Colors.amber, Colors.accent3, Colors.accent4];

const GRADE_COLOR = {
  A: Colors.accent4, 'A-': Colors.accent4,
  'B+': Colors.purple, B: Colors.purple, 'B-': Colors.purple,
  'C+': Colors.amber, C: Colors.amber,
  D: Colors.accent3, F: Colors.accent3,
};

const STATUS_STYLE = {
  on_track:  { label: 'On track',     color: Colors.accent4 },
  at_risk:   { label: 'Close',        color: Colors.warn },
  off_track: { label: 'Behind target', color: Colors.accent3 },
  unreachable: { label: 'Out of reach', color: Colors.accent3 },
};
const TREND_ICON = {
  improving: { name: 'trending-up',   color: Colors.accent4, label: 'Improving' },
  steady:    { name: 'remove',        color: Colors.muted,   label: 'Steady' },
  declining: { name: 'trending-down', color: Colors.accent3, label: 'Declining' },
};

// What the student has to score on the rest of a course to reach the goal grade.
function needText(c, hasTarget) {
  if (c.remainingWeight <= 0) return `All marks are in: final grade ${c.projectedGrade}`;
  const req   = hasTarget && c.target ? c.target : c.ladder[0];
  const label = hasTarget && c.target ? `${req.grade} (${req.minPct}%)` : 'an A (80%)';
  if (req.status === 'secured')    return `${label} is already secured`;
  if (req.status === 'unreachable') return `${label} is out of reach (best case ${c.maxPossiblePct}%)`;
  return `Need ${req.neededPct}% on the remaining ${c.remainingWeight}% for ${label}`;
}

function PredictionCard({ prediction, target, onSetTarget }) {
  const rows = prediction.courses.filter(c => c.hasMarks);
  const st = STATUS_STYLE[prediction.status];
  let message;
  if (target === null) {
    message = 'Set a GPA target for this semester to see what you need on your remaining assessments.';
  } else if (prediction.status === 'unreachable') {
    message = `A ${target.toFixed(2)} semester GPA is no longer reachable. Even with full marks on everything left, the best you can get is ${prediction.bestCaseGpa.toFixed(2)}. Try a target of ${prediction.bestCaseGpa.toFixed(2)} or lower.`;
  } else if (prediction.status === 'on_track') {
    message = `Your projected semester GPA of ${prediction.projectedGpa.toFixed(2)} meets your ${target.toFixed(2)} target. Keep it up.`;
  } else {
    message = `Projected semester GPA ${prediction.projectedGpa.toFixed(2)} is below your ${target.toFixed(2)} target. Aim for at least ${prediction.targetGrade.grade} (${prediction.targetGrade.minPct}%) in each course.`;
  }

  return (
    <View style={styles.predCard}>
      <View style={styles.predHeader}>
        <View style={styles.predIcon}><Ionicons name="trending-up" size={18} color={Colors.accent} /></View>
        <Text style={styles.predTitle}>Performance Prediction</Text>
        {st && (
          <View style={[styles.predPill, { backgroundColor: `${st.color}1f` }]}>
            <Text style={[styles.predPillText, { color: st.color }]}>{st.label}</Text>
          </View>
        )}
      </View>

      <View style={styles.predStats}>
        <View style={styles.predStat}>
          <Text style={styles.predStatLabel}>Projected GPA</Text>
          <Text style={styles.predStatVal}>{prediction.projectedGpa !== null ? prediction.projectedGpa.toFixed(2) : '—'}</Text>
        </View>
        <View style={styles.predStat}>
          <Text style={styles.predStatLabel}>Target</Text>
          <TouchableOpacity onPress={onSetTarget} activeOpacity={0.7}>
            {target !== null
              ? <Text style={styles.predStatVal}>{target.toFixed(2)} <Ionicons name="pencil" size={13} color={Colors.muted} /></Text>
              : <Text style={styles.predSetLink}>Set target</Text>}
          </TouchableOpacity>
        </View>
      </View>
      <Text style={styles.predMessage}>{message}</Text>

      {rows.map(c => {
        const trend = TREND_ICON[c.trend];
        return (
          <View key={c.id} style={styles.predRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.predCourse} numberOfLines={1}>{c.course_code || c.course_name}</Text>
              <Text style={styles.predMeta}>
                Now {c.currentPct}%  ·  Projected {c.projectedPct}%
                {trend ? `  ·  ${trend.label}` : ''}
              </Text>
              <Text style={styles.predNeed}>{needText(c, target !== null)}</Text>
            </View>
            {trend && <Ionicons name={trend.name} size={18} color={trend.color} style={{ marginRight: 10 }} />}
            <Text style={[styles.predGrade, { color: GRADE_COLOR[c.projectedGrade] || Colors.muted }]}>{c.projectedGrade}</Text>
          </View>
        );
      })}
      <Text style={styles.predFoot}>
        An estimate based on your marks so far, giving more weight to your latest results.
      </Text>
    </View>
  );
}

export default function GPAScreen() {
  const [prediction, setPrediction] = useState(null);
  const [target, setTarget]         = useState(null);
  const [showTarget, setShowTarget] = useState(false);
  const [targetText, setTargetText] = useState('');
  const [courses, setCourses]   = useState([]);
  const [cgpa, setCgpa]         = useState(null);
  const [totalCH, setTotalCH]   = useState(0);
  const [semGpa, setSemGpa]     = useState(null);
  const [semCH, setSemCH]       = useState(0);
  const [semLabel, setSemLabel] = useState(null);
  const [history, setHistory]   = useState([]);
  const [openSem, setOpenSem]   = useState(null);
  const [loading, setLoading]   = useState(true);

  // Modal state
  const [showCourseModal, setShowCourseModal]   = useState(false);
  const [showAssessModal, setShowAssessModal]   = useState(false);
  const [expandedId, setExpandedId]             = useState(null);
  const [saving, setSaving]                     = useState(false);
  const [selectedCourse, setSelectedCourse]     = useState(null);

  const [courseForm, setCourseForm] = useState({ course_code: '', course_name: '', credit_hours: '3', semester: '' });
  const [assessForm, setAssessForm] = useState({ name: '', weight: '', score: '', max_score: '100' });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const token = await AsyncStorage.getItem('unihub_token');
      if (!token) { setLoading(false); return; }
      const goal = await getGpaTarget();
      const [data, pred] = await Promise.all([
        apiFetch('/gpa/summary'),
        apiFetch(`/gpa/prediction${goal !== null ? `?target=${goal}` : ''}`).catch(() => null),   // never block the screen
      ]);
      setTarget(goal);
      setPrediction(pred);
      setCourses(data.courses || []);
      setCgpa(data.cgpa);
      setTotalCH(data.totalCreditHours || 0);
      setSemGpa(data.semesterGpa ?? null);
      setSemCH(data.semesterCreditHours || 0);
      setSemLabel(data.currentSemester || null);
      setHistory(data.history || []);
    } catch (e) {
      console.warn('GPA load error:', e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  function openTarget() {
    setTargetText(target !== null ? target.toFixed(2) : '');
    setShowTarget(true);
  }

  async function saveTarget(clear = false) {
    const value = clear ? null : parseGpaTarget(targetText);
    if (!clear && value === null) {
      return Alert.alert('Invalid target', 'Enter a GPA between 0.01 and 4.00, for example 3.50.');
    }
    await setGpaTarget(value);
    setShowTarget(false);
    load();   // refresh the prediction against the new target
  }

  async function handleAddCourse() {
    if (!courseForm.course_name.trim()) return Alert.alert('Required', 'Course name is required.');
    setSaving(true);
    try {
      await apiFetch('/gpa/courses', {
        method: 'POST',
        body: JSON.stringify({
          course_code:  courseForm.course_code.trim(),
          course_name:  courseForm.course_name.trim(),
          credit_hours: parseInt(courseForm.credit_hours) || 3,
          semester:     courseForm.semester.trim(),
        }),
      });
      setShowCourseModal(false);
      setCourseForm({ course_code: '', course_name: '', credit_hours: '3', semester: '' });
      load();
    } catch (e) { Alert.alert('Error', e.message); }
    finally { setSaving(false); }
  }

  async function handleDeleteCourse(id) {
    Alert.alert('Delete Course', 'Remove this course and all its marks?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete', style: 'destructive',
        onPress: async () => {
          try {
            await apiFetch(`/gpa/courses/${id}`, { method: 'DELETE' });
            load();
          } catch (e) { Alert.alert('Error', e.message); }
        },
      },
    ]);
  }

  async function handleAddAssessment() {
    if (!assessForm.name.trim() || !assessForm.weight) return Alert.alert('Required', 'Name and weight are required.');
    setSaving(true);
    try {
      await apiFetch(`/gpa/courses/${selectedCourse.id}/assessments`, {
        method: 'POST',
        body: JSON.stringify({
          name:      assessForm.name.trim(),
          weight:    parseFloat(assessForm.weight),
          score:     assessForm.score !== '' ? parseFloat(assessForm.score) : null,
          max_score: parseFloat(assessForm.max_score) || 100,
        }),
      });
      setShowAssessModal(false);
      setAssessForm({ name: '', weight: '', score: '', max_score: '100' });
      load();
    } catch (e) { Alert.alert('Error', e.message); }
    finally { setSaving(false); }
  }

  async function handleDeleteAssessment(id) {
    try {
      await apiFetch(`/gpa/assessments/${id}`, { method: 'DELETE' });
      load();
    } catch (e) { Alert.alert('Error', e.message); }
  }

  if (loading) {
    return (
      <SafeAreaView style={styles.container} edges={['top']}>
        <View style={styles.center}><ActivityIndicator color={Colors.accent} size="large" /></View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 40 }}>

        <Text style={styles.title}>GPA Tracker</Text>

        {/* Hero Card */}
        <View style={styles.heroCard}>
          <Text style={styles.heroLabel}>Cumulative GPA (CGPA)</Text>
          <Text style={styles.heroValue}>{cgpa !== null ? cgpa.toFixed(2) : '—'}</Text>
          <Text style={styles.heroSub}>
            {totalCH} credit hours · {history.length + (courses.length ? 1 : 0)} semester{history.length + (courses.length ? 1 : 0) !== 1 ? 's' : ''}
          </Text>
          <View style={styles.heroRow}>
            {[
              { label: 'Sem. GPA', val: semGpa !== null ? semGpa.toFixed(2) : '—' },
              { label: 'Sem. Credits', val: String(semCH) },
              { label: 'Status',  val: cgpa === null ? 'No data' : cgpa >= 3.5 ? 'Dean\'s List' : cgpa >= 3.0 ? 'Good' : cgpa >= 2.0 ? 'Pass' : 'At Risk' },
            ].map((item, i) => (
              <View key={i} style={styles.heroMini}>
                <Text style={styles.heroMiniLabel}>{item.label}</Text>
                <Text style={styles.heroMiniVal}>{item.val}</Text>
              </View>
            ))}
          </View>
        </View>

        {prediction?.courses?.some(c => c.hasMarks) && (
          <PredictionCard prediction={prediction} target={target} onSetTarget={openTarget} />
        )}

        {/* Section Header */}
        <View style={styles.sectionHeader}>
          <View style={{ flex: 1 }}>
            <Text style={styles.sectionTitle}>This Semester</Text>
            {semLabel ? <Text style={styles.sectionSub}>{semLabel}</Text> : null}
          </View>
          <TouchableOpacity style={styles.addCourseBtn} onPress={() => setShowCourseModal(true)}>
            <View style={{ width: 20, height: 20, borderRadius: 7, backgroundColor: Colors.accent, alignItems: 'center', justifyContent: 'center' }}>
              <Ionicons name="add" size={14} color="white" />
            </View>
            <Text style={styles.addBtn}>Add Course</Text>
          </TouchableOpacity>
        </View>

        {courses.length === 0 && (
          <View style={styles.emptyBox}>
            <View style={{ width: 72, height: 72, borderRadius: 22, backgroundColor: `${Colors.purple}25`, alignItems: 'center', justifyContent: 'center', marginBottom: 14 }}>
              <Ionicons name="bar-chart" size={34} color={Colors.purple} />
            </View>
            <Text style={styles.emptyText}>No courses yet</Text>
            <Text style={styles.emptyHint}>Tap "Add Course" to start tracking your GPA</Text>
          </View>
        )}

        {/* Course Cards */}
        <View style={styles.courseList}>
          {courses.map((c, i) => {
            const color    = COURSE_COLORS[i % COURSE_COLORS.length];
            const gradeClr = GRADE_COLOR[c.grade] || Colors.muted;
            const expanded = expandedId === c.id;
            return (
              <View key={c.id} style={styles.courseCard}>
                <TouchableOpacity style={styles.courseTop} onPress={() => setExpandedId(expanded ? null : c.id)} activeOpacity={0.7}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.courseName}>{c.course_name}</Text>
                    <Text style={styles.courseCode}>{c.course_code}  ·  {c.credit_hours} CH  {c.semester ? `·  ${c.semester}` : ''}</Text>
                  </View>
                  <Text style={[styles.courseGrade, { color: gradeClr }]}>{c.grade || '—'}</Text>
                </TouchableOpacity>

                {c.totalPct !== null && (
                  <>
                    <View style={styles.progressTrack}>
                      <View style={[styles.progressFill, { width: `${Math.min(c.totalPct, 100)}%`, backgroundColor: color }]} />
                    </View>
                    <Text style={styles.progressPct}>{c.totalPct.toFixed(1)}%  ·  GP {c.gradePoint?.toFixed(2)}</Text>
                  </>
                )}

                {/* Expanded: assessments */}
                {expanded && (
                  <View style={styles.assessSection}>
                    <View style={styles.assessHeader}>
                      <Text style={styles.assessTitle}>Assessments</Text>
                      <TouchableOpacity onPress={() => { setSelectedCourse(c); setShowAssessModal(true); }}>
                        <Text style={styles.addBtn}>+ Add Mark</Text>
                      </TouchableOpacity>
                    </View>
                    {c.assessments?.length === 0 && (
                      <Text style={styles.noAssess}>No marks added yet</Text>
                    )}
                    {c.assessments?.map(a => (
                      <View key={a.id} style={styles.assessRow}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.assessName}>{a.name}</Text>
                          <Text style={styles.assessWeight}>Weight: {a.weight}%</Text>
                        </View>
                        <Text style={styles.assessScore}>
                          {a.score !== null ? `${a.score}/${a.max_score}` : '—'}
                        </Text>
                        <TouchableOpacity style={styles.delBtn} onPress={() => handleDeleteAssessment(a.id)}>
                          <Ionicons name="trash-outline" size={15} color={Colors.accent3} />
                        </TouchableOpacity>
                      </View>
                    ))}
                    <TouchableOpacity style={styles.deleteCourseBtn} onPress={() => handleDeleteCourse(c.id)}>
                      <Text style={styles.deleteCourseBtnText}>Delete Course</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            );
          })}
        </View>

        {/* History: finished semesters (still counted in CGPA) */}
        {history.length > 0 && (
          <>
            <View style={styles.sectionHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.sectionTitle}>History</Text>
                <Text style={styles.sectionSub}>Finished semesters, counted in your CGPA</Text>
              </View>
            </View>
            <View style={styles.courseList}>
              {history.map(h => {
                const open = openSem === h.semester;
                return (
                  <View key={h.semester} style={styles.courseCard}>
                    <TouchableOpacity style={styles.courseTop} onPress={() => setOpenSem(open ? null : h.semester)} activeOpacity={0.7}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.courseName}>{h.semester}</Text>
                        <Text style={styles.courseCode}>{h.courses.length} course{h.courses.length !== 1 ? 's' : ''}  ·  {h.creditHours} CH</Text>
                      </View>
                      <View style={{ alignItems: 'flex-end' }}>
                        <Text style={styles.histGpaLabel}>GPA</Text>
                        <Text style={styles.histGpa}>{h.gpa !== null ? h.gpa.toFixed(2) : '—'}</Text>
                      </View>
                      <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={Colors.muted} style={{ marginLeft: 10 }} />
                    </TouchableOpacity>
                    {open && (
                      <View style={styles.assessSection}>
                        {h.courses.map(c => (
                          <View key={c.id} style={styles.assessRow}>
                            <View style={{ flex: 1 }}>
                              <Text style={styles.assessName}>{c.course_name}</Text>
                              <Text style={styles.assessWeight}>
                                {c.course_code ? `${c.course_code}  ·  ` : ''}{c.credit_hours} CH{c.totalPct !== null ? `  ·  ${c.totalPct.toFixed(1)}%` : ''}
                              </Text>
                            </View>
                            <Text style={[styles.histGrade, { color: GRADE_COLOR[c.grade] || Colors.muted }]}>{c.grade || '—'}</Text>
                          </View>
                        ))}
                      </View>
                    )}
                  </View>
                );
              })}
            </View>
          </>
        )}

      </ScrollView>

      {/* Add Course Modal */}
      <Modal visible={showCourseModal} animationType="slide" transparent onRequestClose={() => setShowCourseModal(false)}>
        <KeyboardAvoidingView style={styles.modalOverlay} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Add Course</Text>
              <TouchableOpacity onPress={() => setShowCourseModal(false)}><Ionicons name="close" size={22} color={Colors.muted} /></TouchableOpacity>
            </View>
            {[
              { key: 'course_name', label: 'Course Name *', placeholder: 'Data Structures & Algorithms' },
              { key: 'course_code', label: 'Course Code *', placeholder: 'CSC3534' },
              { key: 'credit_hours', label: 'Credit Hours', placeholder: '3', keyboardType: 'numeric' },
              { key: 'semester', label: 'Semester', placeholder: 'March 2026' },
            ].map(f => (
              <View key={f.key} style={styles.mField}>
                <Text style={styles.mLabel}>{f.label}</Text>
                <TextInput
                  style={styles.mInput}
                  placeholder={f.placeholder}
                  placeholderTextColor={Colors.muted}
                  keyboardType={f.keyboardType || 'default'}
                  value={courseForm[f.key]}
                  onChangeText={v => setCourseForm(p => ({ ...p, [f.key]: v }))}
                  autoCapitalize={f.key === 'course_code' ? 'characters' : 'words'}
                />
              </View>
            ))}
            <TouchableOpacity style={[styles.saveBtn, saving && { opacity: 0.6 }]} onPress={handleAddCourse} disabled={saving}>
              {saving ? <ActivityIndicator color="white" /> : <Text style={styles.saveBtnText}>Add Course</Text>}
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Add Assessment Modal */}
      <Modal visible={showAssessModal} animationType="slide" transparent onRequestClose={() => setShowAssessModal(false)}>
        <KeyboardAvoidingView style={styles.modalOverlay} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Add Mark — {selectedCourse?.course_code}</Text>
              <TouchableOpacity onPress={() => setShowAssessModal(false)}><Ionicons name="close" size={22} color={Colors.muted} /></TouchableOpacity>
            </View>
            {[
              { key: 'name',      label: 'Assessment Name *', placeholder: 'Midterm Exam',  keyboardType: 'default' },
              { key: 'weight',    label: 'Weight (%) *',      placeholder: '30',            keyboardType: 'numeric' },
              { key: 'score',     label: 'Score (optional)',   placeholder: '75',            keyboardType: 'numeric' },
              { key: 'max_score', label: 'Max Score',          placeholder: '100',           keyboardType: 'numeric' },
            ].map(f => (
              <View key={f.key} style={styles.mField}>
                <Text style={styles.mLabel}>{f.label}</Text>
                <TextInput
                  style={styles.mInput}
                  placeholder={f.placeholder}
                  placeholderTextColor={Colors.muted}
                  keyboardType={f.keyboardType}
                  value={assessForm[f.key]}
                  onChangeText={v => setAssessForm(p => ({ ...p, [f.key]: v }))}
                  autoCapitalize="words"
                />
              </View>
            ))}
            <TouchableOpacity style={[styles.saveBtn, saving && { opacity: 0.6 }]} onPress={handleAddAssessment} disabled={saving}>
              {saving ? <ActivityIndicator color="white" /> : <Text style={styles.saveBtnText}>Save Mark</Text>}
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* GPA Target Modal (same setting as Profile → GPA Target) */}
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
            {target !== null && (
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
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8 },
  chip: { paddingVertical: 7, paddingHorizontal: 14, borderRadius: 99, borderWidth: 1, borderColor: Colors.border, backgroundColor: Colors.bg },
  chipActive: { backgroundColor: Colors.accent, borderColor: Colors.accent },
  chipText: { fontSize: 12, fontWeight: '600', color: Colors.muted },
  chipTextActive: { color: 'white' },
  clearBtn: { alignItems: 'center', paddingVertical: 14 },
  clearBtnText: { fontSize: 13, fontWeight: '700', color: Colors.accent3 },
  container: { flex: 1, backgroundColor: Colors.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 28, fontWeight: '800', color: Colors.text, padding: 22, paddingBottom: 16 },

  heroCard: {
    marginHorizontal: 22, marginBottom: 16,
    borderRadius: 24, padding: 24, backgroundColor: Colors.navy, overflow: 'hidden',
  },
  heroLabel: { fontSize: 13, color: 'rgba(255,255,255,0.8)', marginBottom: 6 },
  heroValue: { fontSize: 60, fontWeight: '800', color: 'white', lineHeight: 68 },
  heroSub: { fontSize: 13, color: 'rgba(255,255,255,0.7)', marginTop: 6 },
  heroRow: { flexDirection: 'row', gap: 10, marginTop: 18 },
  heroMini: { flex: 1, backgroundColor: 'rgba(255,255,255,0.15)', borderRadius: 12, padding: 10 },
  heroMiniLabel: { fontSize: 11, color: 'rgba(255,255,255,0.7)', marginBottom: 3 },
  heroMiniVal: { fontSize: 16, fontWeight: '800', color: 'white' },

  sectionHeader: {
    flexDirection: 'row', justifyContent: 'space-between',
    alignItems: 'center', paddingHorizontal: 22, marginBottom: 12,
  },
  sectionTitle: { fontSize: 16, fontWeight: '700', color: Colors.text },
  sectionSub: { fontSize: 11, color: Colors.muted, marginTop: 2 },
  histGpaLabel: { fontSize: 10, fontWeight: '700', color: Colors.muted, textTransform: 'uppercase' },
  histGpa: { fontSize: 20, fontWeight: '800', color: Colors.text },
  histGrade: { fontSize: 16, fontWeight: '800', marginLeft: 10 },
  addCourseBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: `${Colors.accent}14`, borderWidth: 1, borderColor: `${Colors.accent}40`,
    paddingVertical: 7, paddingHorizontal: 12, borderRadius: 999,
  },
  addBtn: { fontSize: 13, color: Colors.accent, fontWeight: '700' },

  emptyBox: { alignItems: 'center', paddingVertical: 40 },
  emptyIcon: { fontSize: 40, marginBottom: 12 },
  emptyText: { fontSize: 15, fontWeight: '600', color: Colors.text, marginBottom: 4 },
  emptyHint: { fontSize: 12, color: Colors.muted, textAlign: 'center', paddingHorizontal: 40 },

  courseList: { paddingHorizontal: 22, gap: 10 },
  courseCard: {
    backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.border,
    borderRadius: 18, padding: 16,
  },
  courseTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 12 },
  courseName: { fontSize: 14, fontWeight: '600', color: Colors.text },
  courseCode: { fontSize: 11, color: Colors.muted, marginTop: 2 },
  courseGrade: { fontSize: 26, fontWeight: '800' },
  progressTrack: { height: 6, backgroundColor: Colors.surface2, borderRadius: 99, overflow: 'hidden' },
  progressFill: { height: 6, borderRadius: 99 },
  progressPct: { fontSize: 11, color: Colors.muted, marginTop: 6 },

  assessSection: { marginTop: 12, borderTopWidth: 1, borderTopColor: Colors.border, paddingTop: 12 },
  assessHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
  assessTitle: { fontSize: 12, fontWeight: '700', color: Colors.text, textTransform: 'uppercase', letterSpacing: 0.6 },
  noAssess: { fontSize: 12, color: Colors.muted, marginBottom: 8 },
  assessRow: {
    flexDirection: 'row', alignItems: 'center', paddingVertical: 8,
    borderBottomWidth: 1, borderBottomColor: Colors.border, gap: 8,
  },
  assessName: { fontSize: 13, fontWeight: '500', color: Colors.text },
  assessWeight: { fontSize: 11, color: Colors.muted },
  assessScore: { fontSize: 14, fontWeight: '700', color: Colors.accent },
  delBtn: { padding: 4 },
  delBtnText: { color: Colors.accent3, fontSize: 14 },

  deleteCourseBtn: {
    marginTop: 14, alignItems: 'center', paddingVertical: 10, borderRadius: 12,
    borderWidth: 1.5, borderColor: Colors.accent3, backgroundColor: `${Colors.accent3}0d`,
  },
  deleteCourseBtnText: { fontSize: 13, color: Colors.accent3, fontWeight: '700' },

  modalOverlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.5)' },
  modalCard: {
    backgroundColor: Colors.surface, borderTopLeftRadius: 28, borderTopRightRadius: 28,
    padding: 24, maxHeight: '80%',
  },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 },
  modalTitle: { fontSize: 18, fontWeight: '800', color: Colors.text, flex: 1 },
  modalClose: { fontSize: 18, color: Colors.muted, padding: 4 },

  mField: { marginBottom: 16 },
  mLabel: { fontSize: 11, fontWeight: '700', color: Colors.text, textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 8 },
  mInput: {
    backgroundColor: Colors.bg, borderWidth: 1, borderColor: Colors.border,
    borderRadius: 12, paddingHorizontal: 14, height: 46, fontSize: 14, color: Colors.text,
  },
  saveBtn: {
    backgroundColor: Colors.accent, borderRadius: 14,
    height: 52, alignItems: 'center', justifyContent: 'center', marginTop: 4, marginBottom: 8,
  },
  saveBtnText: { color: 'white', fontSize: 16, fontWeight: '800' },

  predCard: {
    marginHorizontal: 22, marginBottom: 20, padding: 18, borderRadius: 20,
    backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.border,
  },
  predHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 14 },
  predIcon: {
    width: 32, height: 32, borderRadius: 10, backgroundColor: `${Colors.accent}18`,
    alignItems: 'center', justifyContent: 'center',
  },
  predTitle: { flex: 1, fontSize: 15, fontWeight: '800', color: Colors.text },
  predPill: { borderRadius: 99, paddingHorizontal: 10, paddingVertical: 4 },
  predPillText: { fontSize: 11, fontWeight: '800' },
  predStats: { flexDirection: 'row', gap: 10, marginBottom: 12 },
  predStat: { flex: 1, backgroundColor: Colors.bg, borderRadius: 12, padding: 12 },
  predStatLabel: { fontSize: 11, color: Colors.muted, marginBottom: 4 },
  predStatVal: { fontSize: 22, fontWeight: '800', color: Colors.text },
  predSetLink: { fontSize: 15, fontWeight: '800', color: Colors.accent, paddingTop: 4 },
  predMessage: { fontSize: 13, color: Colors.text, lineHeight: 19, marginBottom: 6 },
  predRow: {
    flexDirection: 'row', alignItems: 'center', paddingVertical: 10,
    borderTopWidth: 1, borderTopColor: Colors.border,
  },
  predCourse: { fontSize: 13, fontWeight: '700', color: Colors.text },
  predMeta: { fontSize: 11, color: Colors.muted, marginTop: 2 },
  predNeed: { fontSize: 12, color: Colors.accent, fontWeight: '600', marginTop: 3 },
  predGrade: { fontSize: 22, fontWeight: '800', minWidth: 30, textAlign: 'right' },
  predFoot: { fontSize: 10, color: Colors.muted, marginTop: 8 },
});
