import { create } from 'zustand';
import { api, ApiError, type Server } from '../lib/api';
import { vpn, deviceName, platformName, DEFAULT_BLOCKING_DNS } from '../lib/vpn';
import { loadPrefs, savePrefs, DEFAULT_PREFS, type Prefs } from '../lib/prefs';
import { useAuthStore } from './useAuthStore';
import { rankServers, connectOrder } from '../lib/smart';
import { EMPTY_HISTORY, saveHistory, type History } from '../lib/history';

type Status = 'disconnected' | 'connecting' | 'connected';

type VpnState = Prefs & History & {
  // Filled by store/sessionMonitor.ts while connected.
  traffic: { rxBytes: number; txBytes: number };
  speed: { down: number; up: number } | null; // bytes per second
  allowanceBytes: number | null; // left today when this connection started; null = unlimited
  notice: string | null;
  recordLatency: (serverId: string, ms: number) => void;
  smartConnect: () => Promise<void>;
  ready: boolean;
  servers: Server[];
  serversLoading: boolean;
  serversError: string | null;

  status: Status;
  connectedAt: number | null;
  connectedServerId: string | null;
  error: string | null;
  needsUpgrade: boolean;
  guardActive: boolean;
  // A setting that only applies on the next connection changed while connected.
  reconnectHint: boolean;

  init: () => Promise<void>;
  loadServers: () => Promise<void>;
  selectServer: (id: string) => Promise<void>;
  toggleFavorite: (id: string) => void;
  toggleConnect: () => Promise<void>;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  clearError: () => void;
  setKillSwitch: (on: boolean) => Promise<void>;
  setLockdown: (on: boolean) => Promise<void>;
  setBlockAds: (on: boolean) => void;
  setAutoConnect: (on: boolean) => void;
  setExcludedApps: (apps: string[]) => void;
  reset: () => Promise<void>;
};

const isPaid = () => (useAuthStore.getState().user?.planId ?? 'free') !== 'free';

function bestServer(servers: Server[], latency: Record<string, number>): Server | undefined {
  return rankServers(servers, isPaid(), latency)[0] ?? servers.find((s) => s.live);
}

// Refreshes in a row that showed the connected server as offline.
let offlineRefreshes = 0;

const prefKeys = Object.keys(DEFAULT_PREFS) as (keyof Prefs)[];

let unsubscribe: (() => void) | null = null;

export const useVpnStore = create<VpnState>((set, get) => {
  const persist = () => {
    const s = get();
    void savePrefs(Object.fromEntries(prefKeys.map((k) => [k, s[k]])) as Prefs);
  };
  const update = (patch: Partial<VpnState>, { applyOnReconnect = false } = {}) => {
    set({ ...patch, ...(applyOnReconnect && get().status === 'connected' ? { reconnectHint: true } : {}) });
    persist();
  };

  return {
    ...DEFAULT_PREFS,
    ...EMPTY_HISTORY,
    traffic: { rxBytes: 0, txBytes: 0 },
    speed: null,
    allowanceBytes: null,
    notice: null,
    ready: false,
    servers: [],
    serversLoading: false,
    serversError: null,
    status: 'disconnected',
    connectedAt: null,
    connectedServerId: null,
    error: null,
    needsUpgrade: false,
    guardActive: false,
    reconnectHint: false,

    init: async () => {
      if (get().ready) return;
      const prefs = await loadPrefs();
      const active = await vpn.isActive();
      set({ ...prefs, ready: true, status: active ? 'connected' : 'disconnected', connectedAt: active ? Date.now() : null, connectedServerId: active ? prefs.serverId : null, guardActive: await vpn.isGuardActive() });
      await vpn.setKillSwitch(prefs.killSwitch);

      unsubscribe?.();
      unsubscribe = vpn.onState(async (e) => {
        if (e.state === 'down' && e.unexpected) {
          const guard = await vpn.isGuardActive();
          set({
            status: 'disconnected', connectedAt: null, connectedServerId: null, guardActive: guard,
            error: guard ? 'Connection lost. Kill Switch is blocking traffic until you reconnect.' : 'Connection lost. Tap Connect to reconnect.',
          });
        }
      });

      if (prefs.autoConnect && !active && vpn.available) {
        await get().loadServers();
        await get().connect();
      }
    },

    loadServers: async () => {
      set({ serversLoading: true, serversError: null });
      try {
        // Signed in, so that dedicated servers assigned to this account are included.
        const { servers } = await api<{ servers: Server[] }>('/servers');
        const current = get().serverId;
        const keep = current && servers.some((s) => s.id === current && s.live);
        set({ servers, serversLoading: false, serverId: keep ? current : bestServer(servers, get().latency)?.id ?? null });
        if (!keep) persist();

        // Move off a server that went into maintenance, was removed, or stayed offline for two refreshes.
        const { status, connectedServerId } = get();
        if (status !== 'connected' || !connectedServerId) { offlineRefreshes = 0; return; }
        const mine = servers.find((s) => s.id === connectedServerId);
        offlineRefreshes = mine?.status === 'OFFLINE' ? offlineRefreshes + 1 : 0;
        if (mine && mine.status !== 'MAINTENANCE' && offlineRefreshes < 2) return;
        const next = rankServers(servers, isPaid(), get().latency).find((s) => s.id !== connectedServerId);
        if (!next) return;
        offlineRefreshes = 0;
        set({ serverId: next.id });
        await get().connect();
        if (get().connectedServerId === next.id) set({ notice: `${mine?.city ?? 'Your server'} became unavailable. Moved you to ${next.city}.` });
      } catch (e: any) {
        set({ serversLoading: false, serversError: e?.message || 'Could not load servers.' });
      }
    },

    selectServer: async (id) => {
      const s = get().servers.find((x) => x.id === id);
      if (!s || !s.live) return;
      update({ serverId: id, error: null, needsUpgrade: false });
      // Already connected somewhere else: move the tunnel to the new server.
      if (get().status === 'connected' && get().connectedServerId !== id) await get().connect();
    },

    toggleFavorite: (id) => update({ favorites: { ...get().favorites, [id]: !get().favorites[id] } }),

    recordLatency: (serverId, ms) => set({ latency: { ...get().latency, [serverId]: ms } }),

    smartConnect: async () => {
      const best = bestServer(get().servers, get().latency);
      if (!best) return set({ error: 'No server is available right now. Please try again shortly.' });
      update({ serverId: best.id });
      if (get().connectedServerId !== best.id) await get().connect();
    },

    toggleConnect: async () => {
      const { status } = get();
      if (status === 'connecting') return;
      if (status === 'connected') return get().disconnect();
      return get().connect();
    },

    connect: async () => {
      const { serverId, blockAds, excludedApps } = get();
      if (get().status === 'connecting') return;
      if (!vpn.available) return set({ error: vpn.unavailableReason, needsUpgrade: false });
      if (!serverId) return set({ error: 'No server is available right now. Please try again shortly.' });
      const wasConnected = get().status === 'connected';
      set({ status: 'connecting', error: null, needsUpgrade: false, reconnectHint: false, notice: null });
      try {
        if (!(await vpn.requestPermission())) throw new ApiError('Allow Royal-VPN to set up a VPN connection to continue.', 0);
        const publicKey = await vpn.getPublicKey();
        type Config = { endpoint: string; serverPublicKey: string; clientAddress: string; dns: string; blockingDns: string | null; remainingBytes?: number | null };
        // If the server is down or full, try the next best ones.
        const order = connectOrder(get().servers, serverId, isPaid(), get().latency);
        let cfg: Config | null = null;
        let usedId = serverId;
        for (const [i, id] of order.entries()) {
          try {
            cfg = await api<Config>('/vpn/server-config', { method: 'POST', body: { publicKey, serverId: id, deviceName: deviceName(), platform: platformName() } });
            usedId = id;
            break;
          } catch (e) {
            const status = e instanceof ApiError ? e.status : 0;
            if (i === order.length - 1 || ![404, 502, 503].includes(status)) throw e;
          }
        }
        if (!cfg) throw new ApiError('No server is available right now. Please try again shortly.', 0);
        const dns = blockAds && isPaid() ? cfg.blockingDns || DEFAULT_BLOCKING_DNS : cfg.dns;
        if (!(await vpn.start({ ...cfg, dns }, excludedApps))) throw new ApiError('The secure connection could not start. Please try again.', 0);
        const used = get().servers.find((s) => s.id === usedId);
        const wanted = get().servers.find((s) => s.id === serverId);
        set({
          status: 'connected', connectedAt: Date.now(), connectedServerId: usedId, serverId: usedId, guardActive: false,
          allowanceBytes: cfg.remainingBytes ?? null,
          notice: usedId !== serverId && used && wanted ? `${wanted.city} was unavailable. Connected to ${used.city}.` : null,
        });
        persist();
      } catch (e: any) {
        // A failed switch leaves the previous tunnel running: keep saying so.
        if (wasConnected && (await vpn.isActive())) {
          set({ status: 'connected', serverId: get().connectedServerId, error: e?.message || 'Could not switch server.', needsUpgrade: Boolean(e?.upgrade) });
          return;
        }
        const guard = await vpn.isGuardActive();
        set({ status: 'disconnected', connectedAt: null, connectedServerId: null, guardActive: guard, error: e?.message || 'Could not connect.', needsUpgrade: Boolean(e?.upgrade) });
      }
    },

    disconnect: async () => {
      const lockdown = get().lockdown;
      await vpn.stop(lockdown);
      set({ status: 'disconnected', connectedAt: null, connectedServerId: null, reconnectHint: false, guardActive: lockdown ? await vpn.isGuardActive() : false });
    },

    clearError: () => set({ error: null, needsUpgrade: false }),

    setKillSwitch: async (on) => {
      update({ killSwitch: on });
      await vpn.setKillSwitch(on);
      if (!on) set({ guardActive: await vpn.isGuardActive() });
    },

    setLockdown: async (on) => {
      update({ lockdown: on });
      if (get().status === 'connected') return;
      if (on) await vpn.startGuard();
      else await vpn.stopGuard();
      // The guard service starts asynchronously.
      setTimeout(async () => set({ guardActive: await vpn.isGuardActive() }), 800);
    },

    setBlockAds: (on) => update({ blockAds: on }, { applyOnReconnect: true }),
    setAutoConnect: (on) => update({ autoConnect: on }),
    setExcludedApps: (apps) => update({ excludedApps: apps }, { applyOnReconnect: true }),

    reset: async () => {
      await vpn.stop(false);
      await vpn.stopGuard();
      set({ status: 'disconnected', connectedAt: null, connectedServerId: null, error: null, needsUpgrade: false, guardActive: false, reconnectHint: false, notice: null });
      set({ ...EMPTY_HISTORY, allowanceBytes: null });
      await saveHistory(EMPTY_HISTORY);
    },
  };
});

export function useSelectedServer() {
  return useVpnStore((s) => s.servers.find((x) => x.id === s.serverId) ?? null);
}

export function fmtDuration(totalSeconds: number) {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(h)}:${p(m)}:${p(s)}`;
}
