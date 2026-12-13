// Admin (ADMIN_EMAILS only): the server control centre. Works in the web app and on the phone.
import { useCallback, useEffect, useState } from 'react';
import { View, Text, Pressable, ScrollView, TextInput, ActivityIndicator, Alert, Platform, Share, StyleSheet } from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { colors, font, radii } from '../theme';
import { api } from '../lib/api';
import { fmtBytes } from '../lib/vpn';

type Tier = 'free' | 'vip' | 'dedicated';
type Srv = {
  id: string; city: string; country: string; flag: string; tier: Tier; provider: string | null; enabled: boolean; fromConfig: boolean;
  statusHost: string; wgHost: string; maxPeers: number | null; state: string;
  maintenanceFrom: string | null; maintenanceUntil: string | null; maintenanceNote: string | null;
  cpuPct: number | null; memPct: number | null; activeDevices: number | null; uptime7dPct: number | null;
  bytesToday: number; bytes30d: number; failures24h: number; users: string[];
};
type Fleet = { totals: Record<string, number>; countries: Record<string, number>; servers: Srv[] };
type Rules = { dailyMb: Record<Tier, number | null> };

const TIERS: Tier[] = ['free', 'vip', 'dedicated'];
const STATE_COLOR: Record<string, string> = { AVAILABLE: colors.green, FULL: colors.yellow, MAINTENANCE: colors.yellow, OFFLINE: colors.red };
const HOUR = 3600000;

function confirm(title: string, message: string): Promise<boolean> {
  if (Platform.OS === 'web') return Promise.resolve(window.confirm(`${title}\n\n${message}`));
  return new Promise((resolve) =>
    Alert.alert(title, message, [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Delete', style: 'destructive', onPress: () => resolve(true) },
    ])
  );
}

export default function ServerControlScreen() {
  const navigation = useNavigation<any>();
  const [fleet, setFleet] = useState<Fleet | null>(null);
  const [rules, setRules] = useState<Rules | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [command, setCommand] = useState<string | null>(null);

  const fail = useCallback((e: any) => setMsg(e?.message || 'That did not work.'), []);
  const load = useCallback(() => api<Fleet>('/admin/fleet').then(setFleet).catch(fail), [fail]);
  useEffect(() => {
    void load();
    api<{ rules: Rules }>('/admin/rules').then((r) => setRules(r.rules)).catch(fail);
    const id = setInterval(load, 30000);
    return () => clearInterval(id);
  }, [load, fail]);

  const run = async (path: string, method: string, body?: unknown) => {
    setMsg(null);
    try {
      const r = await api<any>(path, { method, body });
      await load();
      return r;
    } catch (e) {
      fail(e);
      return null;
    }
  };

  const t = fleet?.totals;
  return (
    <ScrollView style={styles.screen} contentContainerStyle={{ paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
      <Pressable onPress={() => navigation.goBack()} style={styles.back} hitSlop={10} accessibilityLabel="Back">
        <FontAwesome6 name="chevron-left" size={15} color={colors.textPrimary} />
      </Pressable>
      <Text style={styles.title}>Server control centre</Text>
      {!!msg && <Text style={styles.msg}>{msg}</Text>}

      {!t && !msg && <ActivityIndicator color={colors.orange} style={{ marginVertical: 20 }} />}
      {t && (
        <View style={styles.grid}>
          {([
            ['Servers', t.servers], ['Online', t.online], ['Offline', t.offline], ['Free', t.free], ['VIP', t.vip], ['Dedicated', t.dedicated],
            ['Maintenance', t.maintenance], ['Disabled', t.disabled], ['Active devices', t.activeDevices],
            ['Data today', fmtBytes(t.bytesToday)], ['Data (30d)', fmtBytes(t.bytes30d)], ['Failed connects (24h)', t.failures24h],
          ] as [string, number | string][]).map(([k, v]) => (
            <View key={k} style={styles.tile}><Text style={styles.tileNum}>{v}</Text><Text style={styles.small}>{k}</Text></View>
          ))}
        </View>
      )}
      {fleet && <Text style={styles.small}>By country: {Object.entries(fleet.countries).map(([c, n]) => `${c} ${n}`).join(' · ') || '—'}</Text>}

      <View style={styles.headRow}>
        <Text style={styles.h2}>Servers</Text>
        <Chip label={adding ? 'Close' : '+ Add server'} on={adding} onPress={() => { setAdding((v) => !v); setCommand(null); }} />
      </View>

      {adding && <AddServer onAdded={(cmd) => { setAdding(false); setCommand(cmd); void load(); }} />}
      {!!command && (
        <View style={[styles.card, { borderColor: colors.orange, borderWidth: 1 }]}>
          <Text style={styles.cardTitle}>Run this on the new server</Text>
          <Text style={styles.small}>Copy the exit-server folder to it, run this there, then open the server below and press Test. The command contains a secret and is shown only once.</Text>
          <Text style={styles.code} selectable>{command}</Text>
          <View style={styles.chips}>
            <Chip label="Copy command" onPress={() => { (Platform.OS === 'web' ? navigator.clipboard.writeText(command).then(() => setMsg('Command copied.')) : Share.share({ message: command })).catch(() => {}); }} />
            <Chip label="Done" onPress={() => setCommand(null)} />
          </View>
        </View>
      )}

      {fleet?.servers.map((s) => (
        <View key={s.id} style={styles.card}>
          <Pressable style={styles.srvRow} onPress={() => setOpen(open === s.id ? null : s.id)}>
            <Text style={{ fontSize: 20, color: colors.textPrimary }}>{s.flag}</Text>
            <View style={{ flex: 1 }}>
              <Text style={styles.cardTitle}>{s.city}, {s.country} · {s.tier.toUpperCase()}</Text>
              <Text style={styles.small}>
                CPU {s.cpuPct ?? '—'}% · RAM {s.memPct ?? '—'}% · {s.activeDevices ?? '—'}{s.maxPeers ? `/${s.maxPeers}` : ''} active · up {s.uptime7dPct ?? '—'}%
              </Text>
            </View>
            <Text style={[styles.state, { color: STATE_COLOR[s.state] || colors.textMuted }]}>{s.state}</Text>
          </Pressable>
          {open === s.id && <ServerActions s={s} run={run} onCommand={setCommand} />}
        </View>
      ))}

      {rules && (
        <>
          <Text style={styles.h2}>Daily data allowance</Text>
          <RulesEditor rules={rules} onSave={async (dailyMb) => {
            const r = await run('/admin/rules', 'PUT', { dailyMb });
            if (r) { setRules(r.rules); setMsg('Saved.'); }
          }} />
        </>
      )}
    </ScrollView>
  );
}

type Run = (path: string, method: string, body?: unknown) => Promise<any>;

function ServerActions({ s, run, onCommand }: { s: Srv; run: Run; onCommand: (c: string) => void }) {
  const [city, setCity] = useState(s.city);
  const [country, setCountry] = useState(s.country);
  const [max, setMax] = useState(s.maxPeers ? String(s.maxPeers) : '');
  const [email, setEmail] = useState('');
  const [note, setNote] = useState(s.maintenanceNote || '');
  const [hours, setHours] = useState('2');
  const [startIn, setStartIn] = useState('0');
  const [result, setResult] = useState<string | null>(null);
  const [events, setEvents] = useState<{ at: string; kind: string; detail: string | null }[] | null>(null);
  const path = `/admin/servers/${s.id}`;

  const test = async () => {
    setResult('Testing…');
    const r = await run(`${path}/test`, 'POST', {});
    if (!r) return setResult(null);
    setResult(r.ok
      ? `Agent answered in ${r.latencyMs} ms${r.keySaved ? ', VPN key saved' : ''}${r.keyMatches === false ? '. WARNING: VPN key does not match' : ''}. Connect a phone to confirm the tunnel.`
      : r.error);
  };

  const schedule = () => {
    const from = Date.now() + (Number(startIn) || 0) * HOUR;
    void run(path, 'PATCH', {
      maintenanceFrom: new Date(from).toISOString(),
      maintenanceUntil: Number(hours) > 0 ? new Date(from + Number(hours) * HOUR).toISOString() : null,
      maintenanceNote: note || null,
    });
  };

  const remove = async () => {
    if (!(await confirm(`Delete ${s.city}?`, 'It disappears from the app and every device is removed from it.'))) return;
    await run(path, 'DELETE', { confirm: s.id });
  };

  return (
    <View style={{ gap: 8 }}>
      <Text style={styles.small}>{s.id} · {s.wgHost}{s.provider ? ` · ${s.provider}` : ''} · today {fmtBytes(s.bytesToday)} · 30 days {fmtBytes(s.bytes30d)} · {s.failures24h} failed connects in 24h</Text>
      <View style={styles.chips}>
        <Chip label="Test" onPress={test} />
        <Chip label={s.enabled ? 'Disable' : 'Enable'} onPress={() => run(path, 'PATCH', { enabled: !s.enabled })} />
        <Chip label="Logs" onPress={async () => { const r = await run(`${path}/events`, 'GET'); if (r) setEvents(r.events); }} />
        {!s.fromConfig && <Chip label="Redeploy command" onPress={async () => { const r = await run(`${path}/deploy-command`, 'POST', {}); if (r) onCommand(r.deployCommand); }} />}
        <Chip label="Delete" onPress={remove} />
      </View>
      {!!result && <Text style={styles.msg}>{result}</Text>}
      {events && (events.length ? events.slice(0, 20).map((e, i) => (
        <Text key={i} style={styles.small}>{new Date(e.at).toLocaleString('en-GB')} · {e.kind}{e.detail ? ` · ${e.detail}` : ''}</Text>
      )) : <Text style={styles.small}>No events yet.</Text>)}

      <Text style={styles.label}>Category</Text>
      <View style={styles.chips}>{TIERS.map((tier) => <Chip key={tier} label={tier} on={s.tier === tier} onPress={() => run(path, 'PATCH', { tier })} />)}</View>

      <Text style={styles.label}>Location and maximum connections (empty = no limit)</Text>
      <View style={styles.inputs}>
        <Field value={city} onChangeText={setCity} placeholder="City" />
        <Field value={country} onChangeText={setCountry} placeholder="Country" />
        <Field value={max} onChangeText={setMax} placeholder="Max" keyboardType="number-pad" />
      </View>
      <View style={styles.chips}><Chip label="Save details" onPress={() => run(path, 'PATCH', { city, country, maxPeers: max })} /></View>

      <Text style={styles.label}>Maintenance: starts in (hours) · lasts (hours, 0 = until cleared) · message</Text>
      <View style={styles.inputs}>
        <Field value={startIn} onChangeText={setStartIn} keyboardType="number-pad" />
        <Field value={hours} onChangeText={setHours} keyboardType="number-pad" />
        <Field value={note} onChangeText={setNote} placeholder="Message" />
      </View>
      <View style={styles.chips}>
        <Chip label="Schedule" onPress={schedule} />
        {!!s.maintenanceFrom && <Chip label="Clear maintenance" onPress={() => run(path, 'PATCH', { maintenanceFrom: null, maintenanceUntil: null, maintenanceNote: null })} />}
      </View>
      {!!s.maintenanceFrom && <Text style={styles.small}>Set: {new Date(s.maintenanceFrom).toLocaleString('en-GB')}{s.maintenanceUntil ? ` to ${new Date(s.maintenanceUntil).toLocaleString('en-GB')}` : ' onwards'}</Text>}

      {s.tier === 'dedicated' && (
        <>
          <Text style={styles.label}>Customers with this dedicated server</Text>
          {s.users.map((u) => (
            <View key={u} style={styles.srvRow}>
              <Text style={[styles.small, { flex: 1 }]}>{u}</Text>
              <Chip label="Remove" onPress={() => run(`${path}/users`, 'POST', { email: u, remove: true })} />
            </View>
          ))}
          <View style={styles.inputs}><Field value={email} onChangeText={setEmail} placeholder="Customer email" keyboardType="email-address" /></View>
          <View style={styles.chips}><Chip label="Assign" onPress={async () => { if (await run(`${path}/users`, 'POST', { email })) setEmail(''); }} /></View>
        </>
      )}
    </View>
  );
}

function AddServer({ onAdded }: { onAdded: (command: string) => void }) {
  const [f, setF] = useState({ id: '', city: '', country: '', flag: '', statusHost: '', provider: '', maxPeers: '' });
  const [tier, setTier] = useState<Tier>('free');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));

  async function add() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<{ deployCommand: string }>('/admin/servers', { method: 'POST', body: { ...f, flag: f.flag || '🌍', tier } });
      onAdded(r.deployCommand);
    } catch (e: any) {
      setMsg(e?.message || 'Could not add the server.');
      setBusy(false);
    }
  }

  return (
    <View style={styles.card}>
      <View style={styles.inputs}>
        <Field value={f.id} onChangeText={set('id')} placeholder="Short id, e.g. lag1" />
        <Field value={f.flag} onChangeText={set('flag')} placeholder="Flag 🇳🇬" />
      </View>
      <View style={styles.inputs}>
        <Field value={f.city} onChangeText={set('city')} placeholder="City" />
        <Field value={f.country} onChangeText={set('country')} placeholder="Country" />
      </View>
      <View style={styles.inputs}>
        <Field value={f.statusHost} onChangeText={set('statusHost')} placeholder="Server public IP" />
        <Field value={f.maxPeers} onChangeText={set('maxPeers')} placeholder="Max connections" keyboardType="number-pad" />
      </View>
      <View style={styles.inputs}><Field value={f.provider} onChangeText={set('provider')} placeholder="Provider and plan, e.g. Oracle Always Free" /></View>
      <View style={styles.chips}>{TIERS.map((x) => <Chip key={x} label={x} on={tier === x} onPress={() => setTier(x)} />)}</View>
      <Text style={styles.small}>Before adding a free-tier host, check its monthly data allowance and terms: every customer’s traffic counts against it.</Text>
      {!!msg && <Text style={styles.msg}>{msg}</Text>}
      <View style={styles.chips}>{busy ? <ActivityIndicator color={colors.orange} /> : <Chip label="Add and get setup command" on onPress={add} />}</View>
    </View>
  );
}

function RulesEditor({ rules, onSave }: { rules: Rules; onSave: (dailyMb: Record<Tier, number | null>) => void }) {
  const [v, setV] = useState<Record<Tier, string>>(() => Object.fromEntries(TIERS.map((t) => [t, rules.dailyMb[t] ? String(rules.dailyMb[t]) : ''])) as Record<Tier, string>);
  return (
    <View style={styles.card}>
      <Text style={styles.small}>Megabytes per customer per day. Empty = unlimited. The free-server limit applies to free-plan customers only. While a limit is set, the server records daily data totals for each account.</Text>
      {TIERS.map((t) => (
        <View key={t} style={styles.srvRow}>
          <Text style={[styles.label, { width: 80 }]}>{t}</Text>
          <Field value={v[t]} onChangeText={(x) => setV((o) => ({ ...o, [t]: x }))} placeholder="Unlimited" keyboardType="number-pad" />
        </View>
      ))}
      <View style={styles.chips}>
        <Chip label="Save allowance" on onPress={() => onSave(Object.fromEntries(TIERS.map((t) => [t, v[t].trim() ? Number(v[t]) : null])) as Record<Tier, number | null>)} />
      </View>
    </View>
  );
}

function Chip({ label, on, onPress }: { label: string; on?: boolean; onPress: () => void }) {
  return (
    <Pressable style={[styles.chip, on && styles.chipOn]} onPress={onPress} accessibilityRole="button">
      <Text style={[styles.chipText, on && { color: '#000' }]}>{label}</Text>
    </Pressable>
  );
}

function Field(props: React.ComponentProps<typeof TextInput>) {
  return <TextInput style={styles.input} placeholderTextColor={colors.textFaint} autoCapitalize="none" autoCorrect={false} {...props} />;
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: 20, backgroundColor: colors.bg },
  back: { width: 36, height: 36, borderRadius: 9999, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  title: { fontFamily: font.extraBold, fontSize: 25, color: colors.textPrimary, marginBottom: 12 },
  h2: { fontFamily: font.bold, fontSize: 16, color: colors.textPrimary, marginTop: 18, marginBottom: 10 },
  headRow: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8 },
  tile: { width: '31%', flexGrow: 1, backgroundColor: colors.surfaceMuted, borderRadius: radii.lg, padding: 10 },
  tileNum: { fontFamily: font.bold, fontSize: 15, color: colors.textPrimary },
  card: { backgroundColor: colors.surfaceMuted, borderRadius: radii.xl, padding: 14, gap: 8, marginBottom: 10 },
  cardTitle: { fontFamily: font.semiBold, fontSize: 14, color: colors.textPrimary },
  srvRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  state: { fontFamily: font.bold, fontSize: 10, letterSpacing: 0.5 },
  small: { fontFamily: font.regular, fontSize: 12, color: colors.textMuted },
  label: { fontFamily: font.medium, fontSize: 12, color: colors.textSecondary },
  msg: { fontFamily: font.regular, fontSize: 12, color: colors.orange, marginBottom: 6 },
  code: { fontFamily: Platform.OS === 'android' ? 'monospace' : font.regular, fontSize: 11, color: colors.textPrimary, backgroundColor: colors.surface, padding: 10, borderRadius: radii.md },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 9999, backgroundColor: colors.surface },
  chipOn: { backgroundColor: colors.orange },
  chipText: { fontFamily: font.semiBold, fontSize: 12, color: colors.textPrimary },
  inputs: { flexDirection: 'row', gap: 8 },
  input: { flex: 1, minWidth: 0, backgroundColor: colors.surface, borderRadius: radii.md, paddingHorizontal: 10, paddingVertical: 9, fontFamily: font.regular, fontSize: 13, color: colors.textPrimary },
});
