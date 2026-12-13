// Admin: the latest 100 checkout attempts, and whether each one was paid.
import { useEffect, useState } from 'react';
import { View, Text, Pressable, ScrollView, ActivityIndicator } from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { colors } from '../theme';
import { api } from '../lib/api';
import { adminStyles as s } from './adminStyles';

type Payment = { reference: string; email: string; planName: string; amountNaira: number; status: string; createdAt: string; paidAt: string | null };

const STATUS: Record<string, [string, string]> = {
  paid: ['Paid', '#4ADE80'], pending: ['Not completed', '#FBBF24'], failed: ['Failed', '#FCA5A5'], amount_mismatch: ['Wrong amount: check', '#FCA5A5'],
};
const when = (d: string) => new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export default function PaymentsScreen() {
  const navigation = useNavigation<any>();
  const [list, setList] = useState<Payment[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<{ payments: Payment[] }>('/admin/payments').then((r) => setList(r.payments)).catch((e) => setError(e.message));
  }, []);

  return (
    <ScrollView style={s.screen} contentContainerStyle={{ paddingBottom: 40 }}>
      <Pressable onPress={() => navigation.goBack()} style={s.back} hitSlop={10} accessibilityLabel="Back">
        <FontAwesome6 name="chevron-left" size={15} color={colors.textPrimary} />
      </Pressable>
      <Text style={s.title}>Payments</Text>
      {error && <Text style={s.msg}>{error}</Text>}
      {!list && !error && <ActivityIndicator color={colors.orange} />}
      {list?.length === 0 && <Text style={s.small}>No payments yet.</Text>}
      {list?.map((p) => {
        const [label, color] = STATUS[p.status] ?? [p.status, colors.textMuted];
        return (
          <View key={p.reference} style={[s.card, s.line]}>
            <View style={{ flex: 1 }}>
              <Text style={s.rowTitle}>{p.email}</Text>
              <Text style={s.small}>{p.planName} · {when(p.paidAt ?? p.createdAt)}</Text>
              <Text style={s.small} selectable>{p.reference}</Text>
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <Text style={s.rowTitle}>₦{p.amountNaira.toLocaleString('en-NG')}</Text>
              <Text style={[s.small, { color }]}>{label}</Text>
            </View>
          </View>
        );
      })}
    </ScrollView>
  );
}
