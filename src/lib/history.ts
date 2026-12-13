// Connection history, daily data use and measured latency. Kept only on this device, cleared on sign-out.
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';

export type Session = { serverId: string; label: string; startedAt: number; seconds: number; rxBytes: number; txBytes: number };
export type History = {
  current: Session | null;
  sessions: Session[];
  usageDays: Record<string, number>; // YYYY-MM-DD (local) -> bytes
  latency: Record<string, number>; // server id -> ms
};

export const EMPTY_HISTORY: History = { current: null, sessions: [], usageDays: {}, latency: {} };
export const MAX_SESSIONS = 15;
const KEY = 'royal-vpn.history';

export function dayKey(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function addUsage(days: Record<string, number>, bytes: number) {
  const k = dayKey();
  const next = { ...days, [k]: (days[k] || 0) + bytes };
  for (const old of Object.keys(next).sort().slice(0, -30)) delete next[old];
  return next;
}

export async function loadHistory(): Promise<History> {
  try {
    const raw = Platform.OS === 'web' ? window.localStorage.getItem(KEY) : await SecureStore.getItemAsync(KEY);
    return raw ? { ...EMPTY_HISTORY, ...JSON.parse(raw) } : EMPTY_HISTORY;
  } catch {
    return EMPTY_HISTORY;
  }
}

export async function saveHistory(h: History): Promise<void> {
  try {
    const raw = JSON.stringify(h);
    if (Platform.OS === 'web') window.localStorage.setItem(KEY, raw);
    else await SecureStore.setItemAsync(KEY, raw);
  } catch {
    // History just won't survive a restart.
  }
}
