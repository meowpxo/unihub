import { useCallback, useMemo, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { View, Text, StyleSheet, TouchableOpacity, ActivityIndicator } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '../constants/Colors';
import { apiFetch } from '../constants/api';

// Calendar tab of the Schedule screen: classes, assessments, tasks and academic
// dates on one month view, with the selected day's agenda underneath.

const CATEGORIES = [
  { key: 'class',      label: 'Classes',     color: Colors.accent,  icon: 'school' },
  { key: 'assessment', label: 'Assessments', color: Colors.accent3, icon: 'document-text' },
  { key: 'task',       label: 'Tasks',       color: Colors.warn,    icon: 'checkbox' },
  { key: 'date',       label: 'Dates',       color: Colors.accent4, icon: 'flag' },
];
const CATEGORY = Object.fromEntries(CATEGORIES.map(c => [c.key, c]));
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];

const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// The 6 Monday-to-Sunday weeks shown for a month.
function monthCells(year, month) {
  const first = new Date(year, month, 1);
  const lead = (first.getDay() + 6) % 7;
  return Array.from({ length: 42 }, (_, i) => {
    const d = new Date(year, month, 1 - lead + i);
    return { date: ymd(d), day: d.getDate(), inMonth: d.getMonth() === month };
  });
}

// All-day items first (as in Outlook), then by time.
const byTime = (a, b) => (a.start || '').localeCompare(b.start || '') || a.title.localeCompare(b.title);

function timeLabel(item) {
  if (item.category === 'class') return `${item.start}\n${item.end}`;
  return item.start ? `Due\n${item.start}` : 'All day';
}

export default function CalendarOverview() {
  const now = new Date();
  const today = ymd(now);
  const [cursor, setCursor]     = useState({ year: now.getFullYear(), month: now.getMonth() });
  const [selected, setSelected] = useState(today);
  const [items, setItems]       = useState([]);
  const [clashes, setClashes]   = useState([]);   // days with 2+ deadlines
  const [loading, setLoading]   = useState(true);
  const [error, setError]       = useState(null);
  const [hidden, setHidden]     = useState({});
  const latest = useRef(0);

  const cells = useMemo(() => monthCells(cursor.year, cursor.month), [cursor]);

  const load = useCallback(async () => {
    const request = ++latest.current;
    setLoading(true); setError(null);
    try {
      const data = await apiFetch(`/schedule/calendar?from=${cells[0].date}&to=${cells[41].date}`);
      if (request === latest.current) { setItems(data.items || []); setClashes(data.clashes || []); }
    } catch (e) {
      if (request === latest.current) { setItems([]); setClashes([]); setError(e.message); }
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, [cells]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const visible = useMemo(() => items.filter(i => !hidden[i.category]), [items, hidden]);
  const byDate = useMemo(() => {
    const map = {};
    for (const i of visible) (map[i.date] = map[i.date] || []).push(i);
    return map;
  }, [visible]);

  function changeMonth(delta) {
    const d = new Date(cursor.year, cursor.month + delta, 1);
    setCursor({ year: d.getFullYear(), month: d.getMonth() });
    setSelected(d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() ? today : ymd(d));
  }

  function goToday() {
    setCursor({ year: now.getFullYear(), month: now.getMonth() });
    setSelected(today);
  }

  const agenda = [...(byDate[selected] || [])].sort(byTime);
  const clashSet = new Set(clashes);
  const selectedDeadlines = (byDate[selected] || []).filter(i => i.category !== 'class' && !i.done).length;
  const [y, m, d] = selected.split('-').map(Number);
  const agendaTitle = new Date(y, m - 1, d).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });

  return (
    <View style={styles.wrap}>
      {/* Show or hide each kind of item */}
      <View style={styles.filters}>
        {CATEGORIES.map(c => {
          const off = hidden[c.key];
          return (
            <TouchableOpacity
              key={c.key} activeOpacity={0.8}
              style={[styles.filter, off ? styles.filterOff : { backgroundColor: `${c.color}14`, borderColor: `${c.color}55` }]}
              onPress={() => setHidden(h => ({ ...h, [c.key]: !h[c.key] }))}
            >
              <View style={[styles.filterDot, { backgroundColor: off ? Colors.border : c.color }]} />
              <Text style={[styles.filterText, { color: off ? Colors.muted : c.color }]}>{c.label}</Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* Month grid */}
      <View style={styles.card}>
        <View style={styles.monthRow}>
          <TouchableOpacity onPress={() => changeMonth(-1)} style={styles.navBtn} accessibilityLabel="Previous month">
            <Ionicons name="chevron-back" size={20} color={Colors.text} />
          </TouchableOpacity>
          <Text style={styles.monthTitle}>{MONTHS[cursor.month]} {cursor.year}</Text>
          <TouchableOpacity onPress={goToday} style={styles.todayBtn}>
            <Text style={styles.todayText}>Today</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => changeMonth(1)} style={styles.navBtn} accessibilityLabel="Next month">
            <Ionicons name="chevron-forward" size={20} color={Colors.text} />
          </TouchableOpacity>
        </View>

        <View style={styles.weekRow}>
          {WEEKDAYS.map(w => <Text key={w} style={styles.weekday}>{w}</Text>)}
        </View>

        <View style={styles.grid}>
          {cells.map(c => {
            const isSelected = c.date === selected;
            const isToday = c.date === today;
            const kinds = CATEGORIES.filter(k => (byDate[c.date] || []).some(i => i.category === k.key));
            return (
              <TouchableOpacity
                key={c.date} style={styles.cell} activeOpacity={0.7}
                onPress={() => {
                  setSelected(c.date);
                  if (!c.inMonth) {
                    const [cy, cm] = c.date.split('-').map(Number);
                    setCursor({ year: cy, month: cm - 1 });
                  }
                }}
              >
                <View style={[
                  styles.dayCircle, isToday && styles.dayToday,
                  clashSet.has(c.date) && styles.dayClash, isSelected && styles.daySelected,
                ]}>
                  <Text style={[
                    styles.dayNum, !c.inMonth && styles.dayOut,
                    isToday && { color: Colors.accent, fontWeight: '800' },
                    isSelected && { color: 'white', fontWeight: '800' },
                  ]}>{c.day}</Text>
                </View>
                <View style={styles.dots}>
                  {kinds.map(k => <View key={k.key} style={[styles.dot, { backgroundColor: k.color }]} />)}
                </View>
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      {/* Selected day */}
      <Text style={styles.agendaTitle}>{agendaTitle}</Text>
      {!loading && clashSet.has(selected) && (
        <View style={styles.clashBox}>
          <Ionicons name="warning" size={16} color={Colors.accent3} />
          <Text style={styles.clashText}>
            Clash: {selectedDeadlines} deadlines on this day. Try finishing one of them earlier.
          </Text>
        </View>
      )}
      {loading ? (
        <ActivityIndicator color={Colors.accent} style={{ marginVertical: 24 }} />
      ) : error ? (
        <TouchableOpacity style={styles.errorBox} onPress={load} activeOpacity={0.8}>
          <Ionicons name="alert-circle" size={18} color={Colors.accent3} />
          <Text style={styles.errorText}>{error} Tap to try again.</Text>
        </TouchableOpacity>
      ) : agenda.length === 0 ? (
        <View style={styles.empty}>
          <Ionicons name="sunny-outline" size={26} color={Colors.muted} />
          <Text style={styles.emptyText}>Nothing scheduled for this day</Text>
        </View>
      ) : (
        agenda.map(item => {
          const cat = CATEGORY[item.category];
          return (
            <View key={item.id} style={[styles.item, { borderLeftColor: cat.color }]}>
              <Text style={styles.itemTime}>{timeLabel(item)}</Text>
              <View style={styles.itemBody}>
                <Text style={[styles.itemTitle, item.done && styles.itemDone]} numberOfLines={2}>{item.title}</Text>
                {[item.course_code, item.detail].filter(Boolean).length ? (
                  <Text style={styles.itemMeta} numberOfLines={1}>{[item.course_code, item.detail].filter(Boolean).join(' · ')}</Text>
                ) : null}
              </View>
              <Ionicons name={item.done ? 'checkmark-circle' : cat.icon} size={18} color={item.done ? Colors.accent4 : cat.color} />
            </View>
          );
        })
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 22, paddingTop: 4 },

  filters: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 },
  filter: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: 999, paddingHorizontal: 11, paddingVertical: 6 },
  filterOff: { backgroundColor: Colors.surface, borderColor: Colors.border },
  filterDot: { width: 8, height: 8, borderRadius: 4 },
  filterText: { fontSize: 12, fontWeight: '700' },

  card: { backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.border, borderRadius: 18, padding: 12, marginBottom: 18 },
  monthRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 10 },
  monthTitle: { flex: 1, fontSize: 16, fontWeight: '800', color: Colors.text, marginLeft: 6 },
  navBtn: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  todayBtn: { paddingHorizontal: 10, paddingVertical: 6 },
  todayText: { fontSize: 13, fontWeight: '700', color: Colors.accent },

  weekRow: { flexDirection: 'row', marginBottom: 4 },
  weekday: { width: `${100 / 7}%`, textAlign: 'center', fontSize: 11, fontWeight: '700', color: Colors.muted },

  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  cell: { width: `${100 / 7}%`, height: 50, alignItems: 'center', paddingTop: 3 },
  dayCircle: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  dayToday: { borderWidth: 1.5, borderColor: Colors.accent },
  dayClash: { borderWidth: 2, borderColor: Colors.accent3, backgroundColor: `${Colors.accent3}12` },
  clashBox: {
    flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10,
    backgroundColor: `${Colors.accent3}12`, borderWidth: 1, borderColor: `${Colors.accent3}40`,
    borderRadius: 12, padding: 10,
  },
  clashText: { flex: 1, color: Colors.accent3, fontSize: 12.5, fontWeight: '600' },
  daySelected: { backgroundColor: Colors.accent, borderColor: Colors.accent },
  dayNum: { fontSize: 13.5, color: Colors.text },
  dayOut: { color: `${Colors.muted}70` },
  dots: { flexDirection: 'row', gap: 3, marginTop: 3, height: 6 },
  dot: { width: 6, height: 6, borderRadius: 3 },

  agendaTitle: { fontSize: 16, fontWeight: '800', color: Colors.text, marginBottom: 10 },
  item: {
    flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: Colors.surface,
    borderWidth: 1, borderColor: Colors.border, borderLeftWidth: 4, borderRadius: 12, padding: 12, marginBottom: 8,
  },
  itemTime: { width: 44, fontSize: 11.5, fontWeight: '700', color: Colors.muted, textAlign: 'center', lineHeight: 16 },
  itemBody: { flex: 1 },
  itemTitle: { fontSize: 14, fontWeight: '600', color: Colors.text },
  itemDone: { textDecorationLine: 'line-through', color: Colors.muted },
  itemMeta: { fontSize: 12, color: Colors.muted, marginTop: 2, textTransform: 'capitalize' },

  empty: { alignItems: 'center', paddingVertical: 24, gap: 6 },
  emptyText: { fontSize: 13, color: Colors.muted },
  errorBox: { flexDirection: 'row', gap: 8, backgroundColor: `${Colors.accent3}12`, borderWidth: 1, borderColor: `${Colors.accent3}40`, borderRadius: 12, padding: 12 },
  errorText: { flex: 1, color: Colors.accent3, fontSize: 13 },
});
