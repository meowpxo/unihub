/**
 * AssignmentSheet.js
 *
 * Bottom sheet for one assignment on the course page: details, status, and
 * submitting a file to the student portal (UniHub forwards it; the lecturer sees
 * it on the portal). Before the deadline a submission can be replaced or removed;
 * after it, it is locked. Tasks that didn't come from the portal show details only.
 */
import { useState } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity, Modal, ScrollView,
  ActivityIndicator, Alert, Linking,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '../constants/Colors';
import { apiFetch } from '../constants/api';
import { API_BASE_URL } from '../constants/Config';
import { syncNotifications } from '../constants/notifications';

// "portal_L12" → "L12"; null for tasks that didn't come from the portal.
export const portalAssignmentId = (task) =>
  (task?.source === 'moodle' && /^portal_/.test(task.moodle_id || '')) ? task.moodle_id.slice(7) : null;

// The deadline as a local Date: the portal's date + time, or the task's due date at 23:59.
function deadline(task, info) {
  let y, m, d;
  const raw = info?.due_date || task.due_date;
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(raw))) [y, m, d] = String(raw).split('-').map(Number);
  else { const dt = new Date(raw); if (isNaN(dt)) return null; [y, m, d] = [dt.getFullYear(), dt.getMonth() + 1, dt.getDate()]; }
  const time = info?.due_time || (String(task.notes || '').match(/Due at (\d{1,2}):(\d{2})/) || []).slice(1).join(':') || '23:59';
  const [hh, mm] = time.split(':').map(Number);
  return new Date(y, m - 1, d, hh, mm);
}

// Status chip for the list row and the sheet.
export function assignmentStatus(task, info) {
  const sub = info?.submission;
  if (sub) return sub.late
    ? { label: 'Submitted late', color: Colors.warn, icon: 'checkmark-circle' }
    : { label: 'Submitted', color: Colors.accent4, icon: 'checkmark-circle' };
  if (task.is_done) return { label: 'Done', color: Colors.accent4, icon: 'checkmark-circle' };
  const due = deadline(task, info);
  if (!due) return { label: 'No due date', color: Colors.muted, icon: 'ellipse-outline' };
  const now = new Date();
  if (due < now) return { label: 'Overdue', color: Colors.accent3, icon: 'alert-circle' };
  const days = Math.round((new Date(due.getFullYear(), due.getMonth(), due.getDate()) -
                           new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
  const label = days === 0 ? 'Due today' : days === 1 ? 'Due tomorrow'
              : days <= 7 ? `Due in ${days} days`
              : `Due ${due.toLocaleDateString('en', { day: 'numeric', month: 'short' })}`;
  return { label, color: days <= 1 ? Colors.warn : Colors.muted, icon: 'ellipse-outline' };
}

const fmtWhen = (d) => d.toLocaleString('en', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const fmtSize = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round((b || 0) / 1024))} KB`);

export default function AssignmentSheet({ task, info, portalConnected, onClose, onChanged }) {
  const [busy, setBusy] = useState(null);   // 'submit' | 'remove' | null
  if (!task) return null;

  const aid    = portalAssignmentId(task);
  const sub    = info?.submission || null;
  const status = assignmentStatus(task, info);
  const due    = deadline(task, info);
  const canChange = info ? info.can_change : true;
  const description = info?.description
    || String(task.notes || '').split('\n').filter(l => !/^(Due at|Posted by)/.test(l)).join('\n');

  async function pickAndSubmit() {
    const res = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true, multiple: false });
    if (res.canceled || !res.assets?.length) return;
    const file = res.assets[0];
    if (file.size && file.size > 20 * 1024 * 1024) return Alert.alert('File too large', 'The portal accepts files up to 20 MB.');

    setBusy('submit');
    try {
      const form = new FormData();
      form.append('file', { uri: file.uri, name: file.name, type: file.mimeType || 'application/octet-stream' });
      const data = await apiFetch(`/portal-link/assignments/${encodeURIComponent(aid)}/submission`, {
        method: 'POST', body: form, timeoutMs: 60000,
      });
      Alert.alert(data.message || 'Submitted', `${file.name} was submitted to the portal.`);
      syncNotifications().catch(() => {});   // no more reminders for this one
      onChanged?.();
    } catch (e) {
      Alert.alert('Could not submit', e.message);
    } finally {
      setBusy(null);
    }
  }

  function confirmSubmit() {
    if (!sub) return pickAndSubmit();
    Alert.alert('Replace submission', `Replace ${sub.file_name} with a new file?`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Choose file', onPress: pickAndSubmit },
    ]);
  }

  function confirmRemove() {
    Alert.alert('Remove submission', `Remove ${sub.file_name}? The assignment will show as not submitted again.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove', style: 'destructive',
        onPress: async () => {
          setBusy('remove');
          try {
            await apiFetch(`/portal-link/assignments/${encodeURIComponent(aid)}/submission`, { method: 'DELETE', timeoutMs: 20000 });
            syncNotifications().catch(() => {});   // reminders come back
            onChanged?.();
          } catch (e) {
            Alert.alert('Could not remove', e.message);
          } finally {
            setBusy(null);
          }
        },
      },
    ]);
  }

  return (
    <Modal visible animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text style={styles.title}>{task.title}</Text>
            <TouchableOpacity onPress={onClose}><Ionicons name="close" size={22} color={Colors.muted} /></TouchableOpacity>
          </View>

          <ScrollView showsVerticalScrollIndicator={false}>
            <View style={[styles.chip, { backgroundColor: `${status.color}18` }]}>
              <Ionicons name={status.icon} size={14} color={status.color} />
              <Text style={[styles.chipText, { color: status.color }]}>{status.label}</Text>
            </View>

            {due && (
              <View style={styles.row}>
                <Ionicons name="calendar-outline" size={16} color={Colors.muted} />
                <Text style={styles.rowText}>Due {fmtWhen(due)}</Text>
              </View>
            )}
            {info?.lecturer && (
              <View style={styles.row}>
                <Ionicons name="person-outline" size={16} color={Colors.muted} />
                <Text style={styles.rowText}>Posted by {info.lecturer}</Text>
              </View>
            )}
            {description ? <Text style={styles.desc}>{description}</Text> : null}

            {!aid ? (
              <Text style={styles.note}>This is your own task, not a portal assignment, so there is nothing to submit.</Text>
            ) : !portalConnected ? (
              <Text style={styles.note}>Connect your student portal to submit this assignment from UniHub.</Text>
            ) : (
              <>
                <Text style={styles.section}>Your submission</Text>
                {sub ? (
                  <TouchableOpacity style={styles.fileRow} activeOpacity={0.8}
                    onPress={() => Linking.openURL(`${API_BASE_URL}${sub.file_path}`).catch(e => Alert.alert('Could not open', e.message))}>
                    <Ionicons name="document-attach" size={20} color={Colors.accent} />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.fileName} numberOfLines={1}>{sub.file_name}</Text>
                      <Text style={styles.fileMeta}>
                        {fmtSize(sub.size_bytes)} · submitted {fmtWhen(new Date(sub.submitted_at))}{sub.late ? ' · late' : ''}
                      </Text>
                    </View>
                    <Ionicons name="open-outline" size={18} color={Colors.muted} />
                  </TouchableOpacity>
                ) : (
                  <Text style={styles.note}>Nothing submitted yet.</Text>
                )}

                {sub && !canChange ? (
                  <Text style={styles.note}>The deadline has passed, so this submission is locked.</Text>
                ) : (
                  <>
                    <TouchableOpacity style={[styles.primaryBtn, busy && { opacity: 0.6 }]} onPress={confirmSubmit} disabled={!!busy} activeOpacity={0.85}>
                      {busy === 'submit'
                        ? <ActivityIndicator color="white" />
                        : <>
                            <Ionicons name="cloud-upload-outline" size={18} color="white" />
                            <Text style={styles.primaryBtnText}>{sub ? 'Replace file' : 'Submit file'}</Text>
                          </>}
                    </TouchableOpacity>
                    {!sub && due && due < new Date() && (
                      <Text style={styles.note}>The deadline has passed. You can still submit, but it will be marked late.</Text>
                    )}
                    {sub && (
                      <TouchableOpacity style={styles.removeBtn} onPress={confirmRemove} disabled={!!busy} activeOpacity={0.7}>
                        {busy === 'remove'
                          ? <ActivityIndicator color={Colors.accent3} />
                          : <Text style={styles.removeBtnText}>Remove submission</Text>}
                      </TouchableOpacity>
                    )}
                    <Text style={styles.hint}>PDF, Word, PowerPoint, Excel, text, image or zip · max 20 MB. You can change it until the deadline.</Text>
                  </>
                )}
              </>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.5)' },
  sheet: {
    backgroundColor: Colors.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24,
    padding: 22, paddingBottom: 34, maxHeight: '85%',
  },
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginBottom: 12 },
  title: { flex: 1, fontSize: 18, fontWeight: '800', color: Colors.text },

  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', borderRadius: 99, paddingHorizontal: 10, paddingVertical: 5, marginBottom: 12 },
  chipText: { fontSize: 12, fontWeight: '800' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 },
  rowText: { fontSize: 13, color: Colors.text },
  desc: { fontSize: 13, color: Colors.muted, lineHeight: 19, marginTop: 6 },

  section: { fontSize: 11, textTransform: 'uppercase', letterSpacing: 1, color: Colors.muted, fontWeight: '800', marginTop: 20, marginBottom: 8 },
  fileRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    borderWidth: 1, borderColor: Colors.border, borderRadius: 14, padding: 12, backgroundColor: Colors.bg,
  },
  fileName: { fontSize: 14, fontWeight: '700', color: Colors.text },
  fileMeta: { fontSize: 11, color: Colors.muted, marginTop: 2 },

  primaryBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    backgroundColor: Colors.accent, borderRadius: 14, paddingVertical: 14, marginTop: 14,
  },
  primaryBtnText: { color: 'white', fontSize: 15, fontWeight: '800' },
  removeBtn: { alignItems: 'center', paddingVertical: 12 },
  removeBtnText: { color: Colors.accent3, fontSize: 13, fontWeight: '700' },
  note: { fontSize: 13, color: Colors.muted, marginTop: 8, lineHeight: 18 },
  hint: { fontSize: 11, color: Colors.muted, marginTop: 6, textAlign: 'center' },
});
