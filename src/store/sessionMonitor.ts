// Watches the tunnel while connected: live speed, data use, history, and the daily allowance.
import { vpn } from '../lib/vpn';
import { addUsage, loadHistory, saveHistory, MAX_SESSIONS, type Session } from '../lib/history';
import { useVpnStore } from './useVpnStore';

const TICK_MS = 2000;

export function startSessionMonitor() {
  let last = { rx: 0, tx: 0, at: 0 };
  let ticks = 0;
  let busy = false;
  let resumable: Session | null = null;

  const save = () => {
    const { current, sessions, usageDays, latency } = useVpnStore.getState();
    void saveHistory({ current, sessions, usageDays, latency });
  };

  const finish = () => {
    const { current, sessions } = useVpnStore.getState();
    if (!current) return;
    useVpnStore.setState({ current: null, sessions: [current, ...sessions].slice(0, MAX_SESSIONS), speed: null, traffic: { rxBytes: 0, txBytes: 0 } });
    save();
  };

  const begin = (serverId: string, startedAt: number) => {
    const server = useVpnStore.getState().servers.find((s) => s.id === serverId);
    last = { rx: 0, tx: 0, at: Date.now() };
    useVpnStore.setState({ current: { serverId, label: server ? `${server.city}, ${server.country}` : serverId, startedAt, seconds: 0, rxBytes: 0, txBytes: 0 } });
    save();
  };

  const unsubscribe = useVpnStore.subscribe((s, prev) => {
    if (s.connectedAt === prev.connectedAt) return;
    // The resume below changes connectedAt itself: that is not a new session.
    if (s.current && s.connectedAt === s.current.startedAt) return;
    finish();
    if (!s.connectedAt || !s.connectedServerId) return;
    // The app restarted while the tunnel stayed up: carry the same session on.
    if (resumable && resumable.serverId === s.connectedServerId) {
      const r = resumable;
      resumable = null;
      last = { rx: r.rxBytes, tx: r.txBytes, at: Date.now() };
      useVpnStore.setState({ current: r, connectedAt: r.startedAt });
      return;
    }
    resumable = null;
    begin(s.connectedServerId, s.connectedAt);
  });

  const loaded = loadHistory().then(async (h) => {
    const active = await vpn.isActive();
    if (active) resumable = h.current;
    const ended = !active && h.current ? [h.current] : [];
    useVpnStore.setState({ current: null, sessions: [...ended, ...h.sessions].slice(0, MAX_SESSIONS), usageDays: h.usageDays, latency: h.latency });
  });

  const id = setInterval(async () => {
    const s = useVpnStore.getState();
    if (busy || s.status !== 'connected' || !s.current) return;
    busy = true;
    try {
      const t = await vpn.stats();
      const now = Date.now();
      const state = useVpnStore.getState();
      if (state.status !== 'connected' || !state.current) return;
      // Counters restart with the tunnel.
      const down = t.rxBytes >= last.rx ? t.rxBytes - last.rx : t.rxBytes;
      const up = t.txBytes >= last.tx ? t.txBytes - last.tx : t.txBytes;
      const elapsed = Math.max(1, now - last.at) / 1000;
      last = { rx: t.rxBytes, tx: t.txBytes, at: now };
      useVpnStore.setState({
        traffic: t,
        speed: { down: down / elapsed, up: up / elapsed },
        usageDays: addUsage(state.usageDays, down + up),
        current: { ...state.current, seconds: Math.floor((now - state.current.startedAt) / 1000), rxBytes: t.rxBytes, txBytes: t.txBytes },
      });
      if (++ticks % 15 === 0) save();
      if (state.allowanceBytes != null && t.rxBytes + t.txBytes >= state.allowanceBytes) {
        await state.disconnect();
        useVpnStore.setState({ error: 'You have used today’s data allowance. It resets at midnight UTC.', needsUpgrade: true });
      }
    } catch {
      // Stats are best-effort.
    } finally {
      busy = false;
    }
  }, TICK_MS);

  return {
    loaded,
    stop: () => { clearInterval(id); unsubscribe(); },
  };
}
