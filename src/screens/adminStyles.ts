// Shared look for the admin screens.
import { StyleSheet } from 'react-native';
import { colors, font, radii } from '../theme';

export const adminStyles = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: 20, backgroundColor: colors.bg },
  back: { width: 36, height: 36, borderRadius: 9999, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  title: { fontFamily: font.extraBold, fontSize: 25, color: colors.textPrimary, marginBottom: 12 },
  card: { backgroundColor: colors.surfaceMuted, borderRadius: radii.lg, padding: 14, gap: 8, marginBottom: 8 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  chips: { flexDirection: 'row', gap: 6, flexWrap: 'wrap', alignItems: 'center' },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 9999, backgroundColor: colors.surface },
  chipOn: { backgroundColor: colors.orange },
  chipText: { fontFamily: font.semiBold, fontSize: 13, color: colors.textPrimary },
  chipTextOn: { color: '#000' },
  input: { backgroundColor: colors.surface, borderRadius: radii.md, paddingHorizontal: 12, paddingVertical: 10, fontFamily: font.regular, fontSize: 14, color: colors.textPrimary },
  rowTitle: { fontFamily: font.semiBold, fontSize: 14, color: colors.textPrimary },
  small: { fontFamily: font.regular, fontSize: 12, color: colors.textMuted },
  msg: { fontFamily: font.regular, fontSize: 13, color: colors.orange, marginBottom: 8 },
});
