// Data used and recent connections, from this device's own records, plus any daily allowance from the server.
import { useEffect, useState } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { colors, font, radii } from '../theme';
import { api } from '../lib/api';
import { fmtBytes } from '../lib/vpn';
import { dayKey } from '../lib/history';
import { useVpnStore, fmtDuration } from '../store/useVpnStore';

type Allowance = { tier: string; limitBytes: number; usedBytes: number };
const TIER_NAMES: Record<string, string> = { free: 'Free servers', vip: 'VIP servers', dedicated: 'Dedicated servers' };

export default function ActivityScreen() {
  const navigation = useNavigation<any>();
  const usageDays = useVpnStore((s) => s.usageDays);
  const sessions = useVpnStore((s) => s.sessions);
  const current = useVpnStore((s) => s.current);
  const [allowances, setAllowances] = useState<Allowance[]>([]);

  useEffect(() => {
    api<{ tiers: Allowance[] }>('/usage').then((r) => setAllowances(r.tiers)).catch(() => {});
  }, []);

  const week = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(Date.now() - (6 - i) * 86400000);
    return { key: dayKey(d), label: d.toLocaleDateString('en-GB', { weekday: 'short' }), bytes: usageDays[dayKey(d)] || 0 };
  });
  const max = Math.max(1, ...week.map((d) => d.bytes));
  const month = Object.values(usageDays).reduce((n, b) => n + b, 0);
  const list = current ? [current, ...sessions] : sessions;

  return (
    <ScrollView style={styles.screen} contentContainerStyle={{ paddingBottom: 40 }}>
      <Pressable onPress={() => navigation.goBack()} style={styles.back} hitSlop={10} accessibilityLabel="Back">
        <FontAwesome6 name="chevron-left" size={15} color={colors.textPrimary} />
      </Pressable>
      <Text style={styles.title}>Usage & history</Text>

      {allowances.map((a) => (
        <View key={a.tier} style={styles.card}>
          <Text style={styles.cardTitle}>{TIER_NAMES[a.tier]} today</Text>
          <Text style={styles.small}>{fmtBytes(a.usedBytes)} of {fmtBytes(a.limitBytes)} · resets at midnight UTC</Text>
          <View style={styles.track}><View style={[styles.fill, { width: `${Math.min(100, (a.usedBytes / a.limitBytes) * 100)}%` }]} /></View>
        </View>
      ))}

      <View style={styles.card}>
        <Text style={styles.cardTitle}>Last 7 days</Text>
        {week.map((d) => (
          <View key={d.key} style={styles.dayRow}>
            <Text style={styles.day}>{d.label}</Text>
            <View style={[styles.track, { flex: 1 }]}><View style={[styles.fill, { width: `${(d.bytes / max) * 100}%` }]} /></View>
            <Text style={styles.dayValue}>{fmtBytes(Math.round(d.bytes))}</Text>
          </View>
        ))}
        <Text style={styles.small}>Last 30 days: {fmtBytes(Math.round(month))}, counted on this device while the app is open.</Text>
      </View>

      <Text style={styles.h2}>Recent connections</Text>
      {list.length === 0 && <Text style={styles.small}>Nothing yet.</Text>}
      {list.map((s) => (
        <View key={s.startedAt} style={styles.row}>
          <View style={{ flex: 1 }}>
            <Text style={styles.cardTitle}>{s.label}{current?.startedAt === s.startedAt ? ' · now' : ''}</Text>
            <Text style={styles.small}>{new Date(s.startedAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · {fmtDuration(s.seconds)}</Text>
          </View>
          <Text style={styles.small}>↓ {fmtBytes(s.rxBytes)}{'\n'}↑ {fmtBytes(s.txBytes)}</Text>
        </View>
      ))}
      <Text style={[styles.small, { marginTop: 10 }]}>This history stays on your phone and is erased when you log out.</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: 20, backgroundColor: colors.bg },
  back: { width: 36, height: 36, borderRadius: 9999, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  title: { fontFamily: font.extraBold, fontSize: 25, color: colors.textPrimary, marginBottom: 12 },
  h2: { fontFamily: font.bold, fontSize: 16, color: colors.textPrimary, marginTop: 8, marginBottom: 10 },
  card: { backgroundColor: colors.surfaceMuted, borderRadius: radii.xl, padding: 14, gap: 8, marginBottom: 10 },
  cardTitle: { fontFamily: font.semiBold, fontSize: 14, color: colors.textPrimary },
  small: { fontFamily: font.regular, fontSize: 12, color: colors.textMuted },
  track: { height: 8, borderRadius: 9999, backgroundColor: colors.surface, overflow: 'hidden' },
  fill: { height: 8, borderRadius: 9999, backgroundColor: colors.orange },
  dayRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  day: { width: 34, fontFamily: font.regular, fontSize: 12, color: colors.textSecondary },
  dayValue: { width: 72, textAlign: 'right', fontFamily: font.regular, fontSize: 12, color: colors.textSecondary },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.surfaceMuted, borderRadius: radii.lg, padding: 14, marginBottom: 8 },
});
