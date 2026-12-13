// Admin (ADMIN_EMAILS only): sales numbers, and voucher codes to sell yourself or through agents.
import { useCallback, useEffect, useState } from 'react';
import { View, Text, Pressable, ScrollView, TextInput, ActivityIndicator, StyleSheet } from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { colors, font, radii } from '../theme';
import { api } from '../lib/api';
import { useAuthStore } from '../store/useAuthStore';
import { canPrint, confirmAction, copyCodes, printCodes } from '../lib/codes';

type Stats = { users: number; newThisWeek: number; paying: number; onTrial: number; revenue30dNaira: number; vouchersUsed30d: number; referralsPaid: number };
type Batch = { batch: string; planName: string; days: number; agent: string | null; createdAt: string; total: number; used: number; cancelled: number };
type Agent = { agent: string | null; total: number; used: number; cancelled: number; unused: number };
type Made = { batch: string; planName: string; days: number; agent: string | null; codes: string[] };

const PLANS = [
  { id: 'weekly', label: 'Weekly', days: 7 },
  { id: 'pro', label: 'Pro', days: 30 },
  { id: 'family', label: 'Family', days: 30 },
  { id: 'vip', label: 'VIP', days: 30 },
];
const naira = (n: number) => `₦${n.toLocaleString('en-NG')}`;

export default function AdminScreen() {
  const navigation = useNavigation<any>();
  const signOut = useAuthStore((s) => s.signOut);
  const [stats, setStats] = useState<Stats | null>(null);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [planId, setPlanId] = useState('pro');
  const [days, setDays] = useState('30');
  const [count, setCount] = useState('10');
  const [agent, setAgent] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [made, setMade] = useState<Made | null>(null);

  const load = useCallback(() => {
    api<Stats>('/admin/stats').then(setStats).catch((e) => setMsg(e.message));
    api<{ batches: Batch[] }>('/admin/vouchers').then((r) => setBatches(r.batches)).catch(() => {});
    api<{ agents: Agent[] }>('/admin/agents').then((r) => setAgents(r.agents)).catch(() => {});
  }, []);
  useEffect(load, [load]);

  async function create() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<Made>('/admin/vouchers', { method: 'POST', body: { planId, days: Number(days), count: Number(count), agent: agent.trim() || undefined } });
      setMade(r);
      load();
    } catch (e: any) {
      setMsg(e?.message || 'Could not create codes.');
    } finally {
      setBusy(false);
    }
  }

  const titleOf = (b: { planName: string; days: number; agent: string | null }) => `${b.planName} · ${b.days} days${b.agent ? ` · ${b.agent}` : ''}`;
  const print = (title: string, codes: string[]) => { if (!printCodes(title, codes)) setNote('Allow pop-ups for this page to print.'); };
  const copy = (title: string, codes: string[]) => void copyCodes(`Royal-VPN ${title}`, codes).then((m) => setNote(m || null));

  // The unused, uncancelled codes of a batch, handed to copy or print.
  async function withUnused(b: Batch, use: (title: string, codes: string[]) => void) {
    try {
      const r = await api<{ codes: { code: string; usedAt: string | null; cancelledAt: string | null }[] }>(`/admin/vouchers/${encodeURIComponent(b.batch)}`);
      const unused = r.codes.filter((c) => !c.usedAt && !c.cancelledAt).map((c) => c.code);
      if (!unused.length) return setNote('That batch has no unused codes.');
      use(titleOf(b), unused);
    } catch (e: any) { setNote(e?.message || 'Could not load the batch.'); }
  }

  function cancel(b: Batch) {
    const left = b.total - b.used - b.cancelled;
    confirmAction(`Cancel the ${left} unused code${left === 1 ? '' : 's'} in "${titleOf(b)}"? They will stop working. This cannot be undone.`, 'Cancel codes', () => {
      api<{ cancelled: number }>(`/admin/vouchers/${encodeURIComponent(b.batch)}/cancel`, { method: 'POST', body: {} })
        .then((r) => { setNote(`${r.cancelled} code${r.cancelled === 1 ? '' : 's'} cancelled.`); setMade((m) => (m?.batch === b.batch ? null : m)); load(); })
        .catch((e) => setNote(e.message));
    });
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={{ paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
      {/* On /control this is the only screen, so there is nothing to go back to: offer sign-out instead. */}
      {navigation.canGoBack() ? (
        <Pressable onPress={() => navigation.goBack()} style={styles.back} hitSlop={10} accessibilityLabel="Back">
          <FontAwesome6 name="chevron-left" size={15} color={colors.textPrimary} />
        </Pressable>
      ) : (
        <Pressable onPress={() => void signOut()} style={styles.signOut} hitSlop={10}>
          <Text style={styles.signOutText}>Sign out</Text>
        </Pressable>
      )}
      <Text style={styles.title}>Sales</Text>
      <View style={[styles.chips, { marginBottom: 12 }]}>
        {([['Customers', 'Customers'], ['Payments', 'Payments'], ['Servers', 'ServerControl']] as const).map(([label, screen]) => (
          <Pressable key={screen} style={styles.chip} onPress={() => navigation.navigate(screen)}>
            <Text style={styles.chipText}>{label}</Text>
          </Pressable>
        ))}
      </View>

      {stats ? (
        <View style={styles.grid}>
          {[
            ['Revenue (30 days)', naira(stats.revenue30dNaira)], ['Paying now', String(stats.paying)], ['On free trial', String(stats.onTrial)],
            ['All users', String(stats.users)], ['New this week', String(stats.newThisWeek)], ['Vouchers used (30d)', String(stats.vouchersUsed30d)],
          ].map(([k, v]) => (
            <View key={k} style={styles.tile}><Text style={styles.tileNum}>{v}</Text><Text style={styles.tileLabel}>{k}</Text></View>
          ))}
        </View>
      ) : <ActivityIndicator color={colors.orange} style={{ marginVertical: 20 }} />}

      <Text style={styles.h2}>Make voucher codes</Text>
      <View style={styles.card}>
        <View style={styles.chips}>
          {PLANS.map((p) => (
            <Pressable key={p.id} style={[styles.chip, planId === p.id && styles.chipOn]} onPress={() => { setPlanId(p.id); setDays(String(p.days)); }}>
              <Text style={[styles.chipText, planId === p.id && { color: '#000' }]}>{p.label}</Text>
            </Pressable>
          ))}
        </View>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}><Text style={styles.label}>Days</Text><TextInput style={styles.input} value={days} onChangeText={setDays} keyboardType="number-pad" maxLength={3} /></View>
          <View style={{ flex: 1 }}><Text style={styles.label}>How many</Text><TextInput style={styles.input} value={count} onChangeText={setCount} keyboardType="number-pad" maxLength={3} /></View>
        </View>
        <Text style={styles.label}>Agent name (optional, to track their sales)</Text>
        <TextInput style={styles.input} value={agent} onChangeText={setAgent} placeholder="e.g. Tunde Ikeja" placeholderTextColor={colors.textFaint} maxLength={60} />
        {msg && <Text style={styles.msg}>{msg}</Text>}
        <Pressable style={[styles.btn, busy && { opacity: 0.7 }]} onPress={create} disabled={busy}>
          {busy ? <ActivityIndicator color="#000" /> : <Text style={styles.btnText}>Create codes</Text>}
        </Pressable>
      </View>

      {made && (
        <View style={[styles.card, { borderColor: colors.orange, borderWidth: 1 }]}>
          <Text style={styles.h3}>{made.codes.length} × {made.planName} · {made.days} days{made.agent ? ` · ${made.agent}` : ''}</Text>
          {made.codes.slice(0, 8).map((c) => <Text key={c} style={styles.code} selectable>{c}</Text>)}
          {made.codes.length > 8 && <Text style={styles.small}>…and {made.codes.length - 8} more</Text>}
          <View style={styles.chips}>
            <Pressable style={[styles.chip, styles.chipOn]} onPress={() => copy(titleOf(made), made.codes)}>
              <Text style={[styles.chipText, { color: '#000' }]}>Copy all codes</Text>
            </Pressable>
            {canPrint && (
              <Pressable style={styles.chip} onPress={() => print(titleOf(made), made.codes)}>
                <Text style={styles.chipText}>Print cards</Text>
              </Pressable>
            )}
          </View>
        </View>
      )}

      <Text style={styles.h2}>Batches</Text>
      {batches.length === 0 && <Text style={styles.small}>No codes yet.</Text>}
      {note && <Text style={styles.msg}>{note}</Text>}
      {batches.map((b) => {
        const left = b.total - b.used - b.cancelled;
        return (
          <View key={b.batch} style={styles.card}>
            <Text style={styles.rowTitle}>{titleOf(b)}</Text>
            <Text style={styles.small}>
              {new Date(b.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} · {b.used} of {b.total} used{b.cancelled ? ` · ${b.cancelled} cancelled` : ''}
            </Text>
            {left > 0 && (
              <View style={styles.chips}>
                <Pressable style={styles.chip} onPress={() => void withUnused(b, copy)}><Text style={styles.chipText}>Copy</Text></Pressable>
                {canPrint && <Pressable style={styles.chip} onPress={() => void withUnused(b, print)}><Text style={styles.chipText}>Print</Text></Pressable>}
                <Pressable style={styles.chip} onPress={() => cancel(b)}><Text style={[styles.chipText, { color: '#FCA5A5' }]}>Cancel unused</Text></Pressable>
              </View>
            )}
          </View>
        );
      })}

      {agents.some((a) => a.agent) && <Text style={styles.h2}>Sales by agent</Text>}
      {agents.some((a) => a.agent) && agents.map((a) => (
        <View key={a.agent ?? ''} style={styles.card}>
          <Text style={styles.rowTitle}>{a.agent ?? 'No agent named'}</Text>
          <Text style={styles.small}>{a.total} codes · {a.used} used · {a.unused} unused{a.cancelled ? ` · ${a.cancelled} cancelled` : ''}</Text>
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: 20, backgroundColor: colors.bg },
  back: { width: 36, height: 36, borderRadius: 9999, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  signOut: { alignSelf: 'flex-end', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 9999, backgroundColor: colors.surface },
  signOutText: { fontFamily: font.semiBold, fontSize: 13, color: colors.textPrimary },
  title: { fontFamily: font.extraBold, fontSize: 25, color: colors.textPrimary, marginBottom: 12 },
  h2: { fontFamily: font.bold, fontSize: 16, color: colors.textPrimary, marginTop: 18, marginBottom: 10 },
  h3: { fontFamily: font.semiBold, fontSize: 14, color: colors.textPrimary },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tile: { width: '31%', flexGrow: 1, backgroundColor: colors.surfaceMuted, borderRadius: radii.lg, padding: 12 },
  tileNum: { fontFamily: font.bold, fontSize: 17, color: colors.textPrimary },
  tileLabel: { fontFamily: font.regular, fontSize: 11, color: colors.textMuted, marginTop: 2 },
  card: { backgroundColor: colors.surfaceMuted, borderRadius: radii.xl, padding: 14, gap: 8, marginBottom: 10 },
  chips: { flexDirection: 'row', gap: 6, flexWrap: 'wrap' },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 9999, backgroundColor: colors.surface },
  chipOn: { backgroundColor: colors.orange },
  chipText: { fontFamily: font.semiBold, fontSize: 13, color: colors.textPrimary },
  label: { fontFamily: font.medium, fontSize: 12, color: colors.textSecondary, marginBottom: 4 },
  input: { backgroundColor: colors.surface, borderRadius: radii.md, paddingHorizontal: 12, paddingVertical: 10, fontFamily: font.regular, fontSize: 14, color: colors.textPrimary },
  msg: { fontFamily: font.regular, fontSize: 12, color: '#FCA5A5' },
  btn: { backgroundColor: colors.orange, borderRadius: 9999, paddingVertical: 12, alignItems: 'center', marginTop: 4 },
  btnText: { fontFamily: font.bold, fontSize: 14, color: '#000' },
  code: { fontFamily: font.semiBold, fontSize: 15, color: colors.orange, letterSpacing: 1 },
  small: { fontFamily: font.regular, fontSize: 12, color: colors.textMuted },
  rowTitle: { fontFamily: font.semiBold, fontSize: 14, color: colors.textPrimary },
});
