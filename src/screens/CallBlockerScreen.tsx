// Stops unwanted calls on this phone. Android does the screening; the VPN plays no part, and nothing is uploaded.
import { useCallback, useEffect, useState } from 'react';
import { View, Text, Pressable, ScrollView, TextInput, ActivityIndicator, AppState, StyleSheet } from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import native, { type CallBlockerState, type CallRules } from '../../modules/royal-vpn-android/src/RoyalVpnAndroidModule';
import ToggleSwitch from '../components/ToggleSwitch';
import { colors, font } from '../theme';
import { adminStyles as s } from './adminStyles';

export default function CallBlockerScreen() {
  const navigation = useNavigation<any>();
  const [state, setState] = useState<CallBlockerState | null>(null);
  const [number, setNumber] = useState('');
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(() => {
    native?.getCallBlockerAsync().then(setState).catch(() => setMsg('Could not read the call blocker.'));
  }, []);
  // Reload on return to the app, so calls blocked meanwhile show up.
  useEffect(() => {
    load();
    const sub = AppState.addEventListener('change', (next) => { if (next === 'active') load(); });
    return () => sub.remove();
  }, [load]);

  async function save(change: Partial<CallRules>) {
    if (!state || !native) return;
    const next = { ...state, ...change };
    setState(next);
    await native.setCallBlockerAsync(next.blockHidden, next.blockUnknown, next.numbers);
  }

  function add() {
    const clean = number.replace(/[^\d+]/g, '');
    if (clean.replace(/\D/g, '').length < 3) return setMsg('Enter the full phone number.');
    setMsg(null);
    setNumber('');
    if (state && !state.numbers.includes(clean)) void save({ numbers: [...state.numbers, clean] });
  }

  async function turnOn() {
    const ok = await native?.requestCallScreeningAsync();
    if (!ok) setMsg('Not turned on. Choose Royal-VPN when Android asks which app should screen calls.');
    load();
  }

  return (
    <ScrollView style={s.screen} contentContainerStyle={{ paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
      <Pressable onPress={() => navigation.goBack()} style={s.back} hitSlop={10} accessibilityLabel="Back">
        <FontAwesome6 name="chevron-left" size={15} color={colors.textPrimary} />
      </Pressable>
      <Text style={s.title}>Call blocker</Text>
      <Text style={[s.small, { marginBottom: 12 }]}>Works with or without the VPN. Your numbers stay on this phone.</Text>
      {msg && <Text style={s.msg}>{msg}</Text>}
      {!state && !msg && <ActivityIndicator color={colors.orange} />}
      {state && !state.supported && <Text style={s.small}>Call blocking needs Android 10 or newer.</Text>}
      {state?.supported && (
        <>
          {!state.active && (
            <View style={[s.card, { borderColor: colors.orange, borderWidth: 1 }]}>
              <Text style={s.rowTitle}>Call blocker is off</Text>
              <Text style={s.small}>Let Royal-VPN screen incoming calls so your choices below take effect.</Text>
              <Pressable style={[s.chip, s.chipOn, styles.start]} onPress={turnOn}>
                <Text style={[s.chipText, s.chipTextOn]}>Turn on</Text>
              </Pressable>
            </View>
          )}

          <Rule title="Block hidden numbers" sub="Callers who hide who they are" value={state.blockHidden} onToggle={() => save({ blockHidden: !state.blockHidden })} />
          <Rule title="Block everyone not in contacts" sub="Only people you have saved can ring you. Delivery riders and new callers are blocked too." value={state.blockUnknown} onToggle={() => save({ blockUnknown: !state.blockUnknown })} />

          <Text style={styles.heading}>Blocked numbers</Text>
          <View style={[s.line, { marginBottom: 8 }]}>
            <TextInput style={[s.input, { flex: 1 }]} value={number} onChangeText={setNumber} placeholder="e.g. 0803 123 4567" placeholderTextColor={colors.textFaint} keyboardType="phone-pad" maxLength={20} onSubmitEditing={add} />
            <Pressable style={[s.chip, s.chipOn]} onPress={add}><Text style={[s.chipText, s.chipTextOn]}>Block</Text></Pressable>
          </View>
          <Text style={[s.small, { marginBottom: 8 }]}>A number saved in your contacts still rings. Delete the contact to block it.</Text>
          {state.numbers.map((n) => (
            <View key={n} style={[s.card, s.line]}>
              <Text style={[s.rowTitle, { flex: 1 }]}>{n}</Text>
              <Pressable onPress={() => save({ numbers: state.numbers.filter((x) => x !== n) })} hitSlop={10}>
                <Text style={[s.chipText, { color: '#FCA5A5' }]}>Remove</Text>
              </Pressable>
            </View>
          ))}

          <View style={[s.line, { justifyContent: 'space-between' }]}>
            <Text style={styles.heading}>Recently blocked</Text>
            {state.log.length > 0 && (
              <Pressable onPress={() => { void native?.clearCallLogAsync().then(load); }} hitSlop={10}>
                <Text style={[s.chipText, { color: colors.orange }]}>Clear</Text>
              </Pressable>
            )}
          </View>
          {state.log.length === 0 && <Text style={s.small}>Nothing blocked yet.</Text>}
          {state.log.map((c) => (
            <View key={`${c.at}-${c.number}`} style={s.card}>
              <Text style={s.rowTitle}>{c.number || 'Hidden number'}</Text>
              <Text style={s.small}>{c.reason} · {new Date(c.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</Text>
            </View>
          ))}
        </>
      )}
    </ScrollView>
  );
}

function Rule({ title, sub, value, onToggle }: { title: string; sub: string; value: boolean; onToggle: () => void }) {
  return (
    <View style={[s.card, s.line]}>
      <View style={{ flex: 1 }}>
        <Text style={s.rowTitle}>{title}</Text>
        <Text style={s.small}>{sub}</Text>
      </View>
      <ToggleSwitch value={value} onToggle={onToggle} />
    </View>
  );
}

const styles = StyleSheet.create({
  start: { alignSelf: 'flex-start' },
  heading: { fontFamily: font.bold, fontSize: 16, color: colors.textPrimary, marginTop: 14, marginBottom: 10 },
});
