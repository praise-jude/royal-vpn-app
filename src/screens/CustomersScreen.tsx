// Admin: find a customer by email, see their plan, and add days (e.g. they paid but weren't upgraded).
import { useCallback, useEffect, useState } from 'react';
import { View, Text, Pressable, ScrollView, TextInput, ActivityIndicator } from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { colors } from '../theme';
import { api } from '../lib/api';
import { confirmAction } from '../lib/codes';
import { adminStyles as s } from './adminStyles';

type Customer = { id: number; email: string; planId: string; planName: string; planExpiresAt: string | null; trial: boolean; lifetime: boolean; devices: number; deviceLimit: number; joinedAt?: string };

const PLANS = [['weekly', 'Weekly'], ['pro', 'Pro'], ['family', 'Family'], ['vip', 'VIP']] as const;
export const shortDate = (d: string) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

export default function CustomersScreen() {
  const navigation = useNavigation<any>();
  const [query, setQuery] = useState('');
  const [list, setList] = useState<Customer[] | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [planId, setPlanId] = useState('pro');
  const [days, setDays] = useState('30');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const search = useCallback((q: string) => {
    api<{ customers: Customer[] }>(`/admin/customers?q=${encodeURIComponent(q)}`)
      .then((r) => setList(r.customers))
      .catch((e) => setMsg(e.message));
  }, []);
  // Searches shortly after typing stops.
  useEffect(() => {
    const id = setTimeout(() => search(query.trim()), 300);
    return () => clearTimeout(id);
  }, [query, search]);

  function give(c: Customer) {
    const label = PLANS.find(([id]) => id === planId)?.[1];
    const replaces = c.planId !== 'free' && c.planId !== planId ? ` This replaces their current ${c.planName} plan.` : '';
    confirmAction(`Give ${c.email} ${days} days of ${label}?${replaces}`, 'Add days', () => {
      setBusy(true);
      setMsg(null);
      api<{ customer: Customer }>(`/admin/customers/${c.id}/days`, { method: 'POST', body: { planId, days: Number(days) } })
        .then((r) => { setMsg(`Done. ${r.customer.email} is on ${r.customer.planName} until ${shortDate(r.customer.planExpiresAt!)}.`); setOpen(null); search(query.trim()); })
        .catch((e) => setMsg(e.message))
        .finally(() => setBusy(false));
    });
  }

  return (
    <ScrollView style={s.screen} contentContainerStyle={{ paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
      <Pressable onPress={() => navigation.goBack()} style={s.back} hitSlop={10} accessibilityLabel="Back">
        <FontAwesome6 name="chevron-left" size={15} color={colors.textPrimary} />
      </Pressable>
      <Text style={s.title}>Customers</Text>
      <TextInput style={[s.input, { marginBottom: 10 }]} value={query} onChangeText={setQuery} placeholder="Search by email" placeholderTextColor={colors.textFaint} autoCapitalize="none" />
      {msg && <Text style={s.msg}>{msg}</Text>}
      {!list && <ActivityIndicator color={colors.orange} />}
      {list?.length === 0 && <Text style={s.small}>No customer matches.</Text>}
      {list?.map((c) => (
        <View key={c.id} style={s.card}>
          <Pressable onPress={() => { setOpen(open === c.id ? null : c.id); setPlanId(c.planId === 'free' ? 'pro' : c.planId); }}>
            <Text style={s.rowTitle}>{c.email}</Text>
            <Text style={s.small}>
              {c.planName}{c.trial ? ' (free trial)' : ''}
              {c.lifetime ? ' · lifetime' : c.planExpiresAt ? ` · until ${shortDate(c.planExpiresAt)}` : ''}
              {` · ${c.devices} of ${c.deviceLimit} devices`}
              {c.joinedAt ? ` · joined ${shortDate(c.joinedAt)}` : ''}
            </Text>
          </Pressable>
          {open === c.id && !c.lifetime && (
            <>
              <View style={s.chips}>
                {PLANS.map(([id, label]) => (
                  <Pressable key={id} style={[s.chip, planId === id && s.chipOn]} onPress={() => setPlanId(id)}>
                    <Text style={[s.chipText, planId === id && s.chipTextOn]}>{label}</Text>
                  </Pressable>
                ))}
              </View>
              <View style={s.line}>
                <TextInput style={[s.input, { width: 90 }]} value={days} onChangeText={setDays} keyboardType="number-pad" maxLength={3} accessibilityLabel="Days" />
                <Pressable style={[s.chip, s.chipOn, busy && { opacity: 0.6 }]} onPress={() => give(c)} disabled={busy}>
                  <Text style={[s.chipText, s.chipTextOn]}>Add days</Text>
                </Pressable>
              </View>
            </>
          )}
        </View>
      ))}
    </ScrollView>
  );
}
