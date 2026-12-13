// Server fleet: admin-managed exit servers, health sampling, access rules and daily allowances.
//
// Servers from REAL_SERVERS (env, app_settings or servers.json) keep working untouched. The vpn_servers
// table adds new servers, and can override settings of an existing one (tier, capacity, maintenance,
// enabled) without rewriting that configuration. Only new tables are created here.
const crypto = require('crypto');
const express = require('express');

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS vpn_servers (
    id TEXT PRIMARY KEY,
    city TEXT, country TEXT, flag TEXT, tier TEXT, provider TEXT,
    status_host TEXT, status_port INTEGER, status_key_enc TEXT,
    wg_host TEXT, wg_port INTEGER, wg_public_key TEXT, dns TEXT, blocking_dns TEXT,
    max_peers INTEGER,
    enabled BOOLEAN NOT NULL DEFAULT true,
    maintenance_from TIMESTAMPTZ, maintenance_until TIMESTAMPTZ, maintenance_note TEXT,
    deleted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE TABLE IF NOT EXISTS server_samples (
    server_id TEXT NOT NULL,
    at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ok BOOLEAN NOT NULL,
    cpu_pct REAL, mem_pct REAL, active INTEGER,
    rx_bytes BIGINT, tx_bytes BIGINT
  );
  CREATE INDEX IF NOT EXISTS server_samples_server_at ON server_samples (server_id, at);
  CREATE TABLE IF NOT EXISTS server_events (
    id SERIAL PRIMARY KEY,
    server_id TEXT NOT NULL,
    at TIMESTAMPTZ NOT NULL DEFAULT now(),
    kind TEXT NOT NULL,
    detail TEXT
  );
  CREATE INDEX IF NOT EXISTS server_events_server_at ON server_events (server_id, at);
  CREATE TABLE IF NOT EXISTS dedicated_access (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    server_id TEXT NOT NULL,
    PRIMARY KEY (user_id, server_id)
  );
  CREATE TABLE IF NOT EXISTS peer_usage (
    server_id TEXT NOT NULL,
    public_key TEXT NOT NULL,
    total_bytes BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (server_id, public_key)
  );
  CREATE TABLE IF NOT EXISTS usage_daily (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day DATE NOT NULL,
    tier TEXT NOT NULL,
    bytes BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day, tier)
  );
  CREATE TABLE IF NOT EXISTS vpn_rules (
    id INTEGER PRIMARY KEY,
    rules TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
`;

const TIERS = ['free', 'vip', 'dedicated'];
const PLAN_IDS = ['free', 'weekly', 'pro', 'family', 'vip'];
const MB = 1024 * 1024;
const KEEP_DAYS = 35;

// vipPlans null = any paid plan (today's behaviour). dailyMb null = unlimited.
const DEFAULT_RULES = { vipPlans: null, dedicatedPlans: [], dailyMb: { free: null, vip: null, dedicated: null } };

const ID_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
const HOST_RE = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
const IP_RE = /^[0-9A-Fa-f.:]{3,45}$/;
// Names end up in a shell command and in the JSON that setup.sh writes.
const NAME_RE = /^[^"\\$`\x00-\x1f]{1,60}$/;
const WG_KEY_RE = /^[A-Za-z0-9+/]{42,43}=$/;

const today = () => new Date().toISOString().slice(0, 10);
const shellQuote = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`;

function secretBox(secret) {
  const key = crypto.createHash('sha256').update(`royal-vpn/server-keys:${secret}`).digest();
  return {
    seal(text) {
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
    },
    open(sealed) {
      try {
        const b = Buffer.from(sealed, 'base64');
        const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
        d.setAuthTag(b.subarray(12, 28));
        return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
      } catch {
        return null; // the secret changed: the admin has to set the server's key again
      }
    },
  };
}

// Request body -> column values. Only the fields present are returned; '' or null clears an optional one.
function parseServerFields(body) {
  const out = {};
  const bad = (m) => { throw Object.assign(new Error(m), { status: 400 }); };
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  const text = (k, col, re, label, required) => {
    if (!has(k)) return;
    const v = body[k] === null ? '' : String(body[k]).trim();
    if (!v) { if (required) bad(`${label} is required.`); out[col] = null; return; }
    if (!re.test(v)) bad(`${label} is not valid.`);
    out[col] = v;
  };
  const int = (k, col, min, max, label) => {
    if (!has(k)) return;
    if (body[k] === null || body[k] === '') { out[col] = null; return; }
    const n = Number(body[k]);
    if (!Number.isInteger(n) || n < min || n > max) bad(`${label} must be a whole number from ${min} to ${max}.`);
    out[col] = n;
  };
  const host = { test: (v) => HOST_RE.test(v) || IP_RE.test(v) };
  text('city', 'city', NAME_RE, 'City', true);
  text('country', 'country', NAME_RE, 'Country', true);
  text('flag', 'flag', /^[^"\\$`\x00-\x1f]{1,8}$/, 'Flag');
  text('provider', 'provider', NAME_RE, 'Provider');
  text('statusHost', 'status_host', host, 'Agent address', true);
  text('wgHost', 'wg_host', host, 'VPN address', true);
  text('wgPublicKey', 'wg_public_key', WG_KEY_RE, 'WireGuard public key');
  text('dns', 'dns', IP_RE, 'DNS');
  text('blockingDns', 'blocking_dns', IP_RE, 'Ad-blocking DNS');
  text('maintenanceNote', 'maintenance_note', /^[^\x00-\x1f]{1,200}$/, 'Maintenance note');
  int('statusPort', 'status_port', 1, 65535, 'Agent port');
  int('wgPort', 'wg_port', 1, 65535, 'VPN port');
  int('maxPeers', 'max_peers', 1, 100000, 'Maximum connections');
  if (has('tier')) {
    if (!TIERS.includes(body.tier)) bad('Category must be free, vip or dedicated.');
    out.tier = body.tier;
  }
  if (has('enabled')) out.enabled = Boolean(body.enabled);
  for (const [k, col] of [['maintenanceFrom', 'maintenance_from'], ['maintenanceUntil', 'maintenance_until']]) {
    if (!has(k)) continue;
    if (!body[k]) { out[col] = null; continue; }
    const d = new Date(body[k]);
    if (Number.isNaN(d.getTime())) bad('Maintenance times must be valid dates.');
    out[col] = d;
  }
  return out;
}

function createFleet({ db, env, fetchImpl, envServers, ready }) {
  const box = secretBox(env.SERVER_SECRETS_KEY || env.JWT_SECRET);
  let registryCache = { at: 0, list: null };
  let rulesCache = { at: 0, rules: null };
  const statusCache = new Map(); // id -> { at, status }
  const invalidate = () => { registryCache = { at: 0, list: null }; rulesCache = { at: 0, rules: null }; statusCache.clear(); };
  const logEvent = (serverId, kind, detail) =>
    db.query('INSERT INTO server_events (server_id, kind, detail) VALUES ($1,$2,$3)', [serverId, kind, detail ? String(detail).slice(0, 300) : null]).catch(() => {});

  // ---------- registry ----------
  function merge(base, row) {
    const pick = (col, key, fallback) => (row && row[col] !== null && row[col] !== undefined ? row[col] : base?.[key] ?? fallback);
    return {
      id: base?.id ?? row.id,
      city: pick('city', 'city'), country: pick('country', 'country'), flag: pick('flag', 'flag', '🌍'),
      tier: pick('tier', 'tier', base?.vip ? 'vip' : 'free'),
      provider: pick('provider', 'provider', null),
      statusHost: pick('status_host', 'statusHost'), statusPort: pick('status_port', 'statusPort', 8081),
      statusKey: row?.status_key_enc ? box.open(row.status_key_enc) : base?.statusKey,
      wgHost: pick('wg_host', 'wgHost'), wgPort: pick('wg_port', 'wgPort', 51820), wgPublicKey: pick('wg_public_key', 'wgPublicKey'),
      dns: pick('dns', 'dns', '1.1.1.1'), blockingDns: pick('blocking_dns', 'blockingDns', null),
      exitIps: base?.exitIps,
      maxPeers: pick('max_peers', 'maxPeers', null),
      enabled: row ? row.enabled !== false : true,
      maintenanceFrom: row?.maintenance_from ?? null, maintenanceUntil: row?.maintenance_until ?? null,
      maintenanceNote: row?.maintenance_note ?? null,
      deleted: Boolean(row?.deleted_at),
      fromConfig: Boolean(base),
    };
  }

  // Every server, including disabled ones; deleted ones are left out.
  async function registry() {
    await ready;
    if (registryCache.list && Date.now() - registryCache.at < 15000) return registryCache.list;
    const { rows } = await db.query('SELECT * FROM vpn_servers ORDER BY created_at, id');
    const byId = new Map(rows.map((r) => [r.id, r]));
    const list = [
      ...envServers.map((s) => merge(s, byId.get(s.id))),
      ...rows.filter((r) => !envServers.some((s) => s.id === r.id)).map((r) => merge(null, r)),
    ].filter((s) => !s.deleted);
    registryCache = { at: Date.now(), list };
    return list;
  }
  const find = async (id) => (await registry()).find((s) => s.id === id);
  const usable = (s) => s.enabled && Boolean(s.wgPublicKey && s.wgHost && s.statusHost && s.statusKey);
  const inMaintenance = (s, now = Date.now()) =>
    Boolean(s.maintenanceFrom) && new Date(s.maintenanceFrom).getTime() <= now && (!s.maintenanceUntil || new Date(s.maintenanceUntil).getTime() > now);

  // ---------- talking to the agents ----------
  async function agent(srv, method, path, body, timeoutMs = 6000) {
    return fetchImpl(`http://${srv.statusHost}:${srv.statusPort || 8081}${path}`, {
      method,
      headers: { 'x-royal-status-key': srv.statusKey, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  }
  async function nodeStatus(srv) {
    try {
      const r = await agent(srv, 'GET', '/status', null, 4000);
      return r.ok ? await r.json() : null;
    } catch {
      return null;
    }
  }
  async function cachedStatus(srv) {
    const c = statusCache.get(srv.id);
    if (c && Date.now() - c.at < 15000) return c.status;
    const status = await nodeStatus(srv);
    statusCache.set(srv.id, { at: Date.now(), status });
    return status;
  }

  function describe(srv, s) {
    const active = s?.wgActivePeers ?? null;
    const capacityPct = srv.maxPeers && active != null ? Math.min(100, Math.round((active / srv.maxPeers) * 100)) : null;
    const loads = [s?.cpuPct, s?.memUsedPct, capacityPct].filter((v) => typeof v === 'number');
    const state = inMaintenance(srv) ? 'MAINTENANCE' : !s ? 'OFFLINE' : capacityPct != null && active >= srv.maxPeers ? 'FULL' : 'AVAILABLE';
    return { state, active, capacityPct, loadPct: loads.length ? Math.max(...loads) : null };
  }

  // What customers see. Never includes agent addresses or keys.
  async function publicServers() {
    const list = (await registry()).filter(usable);
    return Promise.all(list.map(async (srv) => {
      const d = describe(srv, await cachedStatus(srv));
      const soon = srv.maintenanceFrom && new Date(srv.maintenanceFrom).getTime() - Date.now() < 48 * 3600000
        && (!srv.maintenanceUntil || new Date(srv.maintenanceUntil).getTime() > Date.now());
      return {
        id: srv.id, city: srv.city, country: srv.country, flag: srv.flag, vip: srv.tier !== 'free', tier: srv.tier, live: true,
        status: d.state,
        // pingMs stays null: the API's round trip to a server says nothing about the customer's latency.
        // The app measures real latency itself once connected. Kept for older app builds.
        pingMs: null, loadPct: d.loadPct, activeUsers: d.active, capacityPct: d.capacityPct,
        maintenance: soon ? { from: srv.maintenanceFrom, until: srv.maintenanceUntil, note: srv.maintenanceNote } : null,
      };
    }));
  }

  // ---------- access rules and allowances ----------
  async function rules() {
    await ready;
    if (rulesCache.rules && Date.now() - rulesCache.at < 15000) return rulesCache.rules;
    const { rows } = await db.query('SELECT rules FROM vpn_rules WHERE id = 1');
    const saved = rows[0] ? JSON.parse(rows[0].rules) : {};
    const out = { ...DEFAULT_RULES, ...saved, dailyMb: { ...DEFAULT_RULES.dailyMb, ...(saved.dailyMb || {}) } };
    rulesCache = { at: Date.now(), rules: out };
    return out;
  }

  // The free-server cap is for free-plan customers; paying customers are only held to the paid tiers' caps.
  const capBytes = (r, tier, planId) => (tier === 'free' && planId !== 'free' ? null : r.dailyMb[tier] != null ? r.dailyMb[tier] * MB : null);

  async function usedToday(userId, tier) {
    const { rows } = await db.query('SELECT bytes::float8 AS bytes FROM usage_daily WHERE user_id = $1 AND day = $2 AND tier = $3', [userId, today(), tier]);
    return rows[0]?.bytes ?? 0;
  }

  async function mayUse(userId, planId, srv) {
    const r = await rules();
    if (srv.tier === 'vip') return r.vipPlans ? r.vipPlans.includes(planId) : planId !== 'free';
    if (srv.tier === 'dedicated') {
      if (r.dedicatedPlans.includes(planId)) return true;
      const { rows } = await db.query('SELECT 1 FROM dedicated_access WHERE user_id = $1 AND server_id = $2', [userId, srv.id]);
      return rows.length > 0;
    }
    return true;
  }

  // Every check before a device is registered on a server. Returns { srv, remainingBytes } or { status, body }.
  async function admit({ userId, planId, serverId, publicKey }) {
    const srv = await find(serverId);
    const no = (status, error, extra = {}) => ({ status, body: { error, ...extra } });
    if (!srv || !usable(srv)) return no(404, 'That server is not available.');
    if (!(await mayUse(userId, planId, srv))) {
      return srv.tier === 'dedicated'
        ? no(403, 'This is a dedicated server that is not assigned to your account.')
        : no(403, 'This location needs a paid plan.', { upgrade: true });
    }
    if (inMaintenance(srv)) return no(503, srv.maintenanceNote || `${srv.city} is under maintenance.`, { retry: true });
    const cap = capBytes(await rules(), srv.tier, planId);
    let remainingBytes = null;
    if (cap != null) {
      remainingBytes = cap - (await usedToday(userId, srv.tier));
      if (remainingBytes <= 0) return no(403, 'You have used today’s data allowance. It resets at midnight UTC.', { upgrade: planId === 'free' });
    }
    if (srv.maxPeers) {
      const s = await cachedStatus(srv);
      if (s && s.wgActivePeers >= srv.maxPeers) {
        const here = await db.query('SELECT 1 FROM devices WHERE wg_public_key = $1 AND server_id = $2 AND revoked_at IS NULL', [publicKey, srv.id]);
        if (!here.rows.length) return no(503, `${srv.city} is full right now.`, { retry: true });
      }
    }
    return { srv, remainingBytes };
  }

  async function registerPeer(srv, publicKey) {
    try {
      const r = await agent(srv, 'POST', '/peer', { publicKey });
      if (!r.ok) { await logEvent(srv.id, 'connect_failed', `agent answered ${r.status}`); return { error: 'Could not register this device with that server.' }; }
      const { address } = await r.json();
      // Start counting from zero for a newly added peer.
      await db.query('INSERT INTO peer_usage (server_id, public_key) VALUES ($1,$2) ON CONFLICT DO NOTHING', [srv.id, publicKey]);
      return { address };
    } catch {
      await logEvent(srv.id, 'connect_failed', 'agent unreachable');
      return { error: 'Could not reach that server.' };
    }
  }

  async function removePeerFrom(srv, publicKey) {
    await db.query('DELETE FROM peer_usage WHERE server_id = $1 AND public_key = $2', [srv.id, publicKey]);
    try {
      return (await agent(srv, 'DELETE', '/peer', { publicKey })).ok;
    } catch {
      return false;
    }
  }

  // Removes a device's key from every server; returns how many confirmed.
  async function removePeer(publicKey) {
    const list = (await registry()).filter((s) => s.statusHost && s.statusKey);
    const done = await Promise.all(list.map((srv) => removePeerFrom(srv, publicKey)));
    return { removed: done.filter(Boolean).length, total: list.length };
  }

  // ---------- sampling ----------
  // Per-user byte counts are collected only for tiers that have a daily allowance.
  async function meter(srv) {
    const r = await rules();
    if (r.dailyMb[srv.tier] == null) return;
    let peers;
    try {
      const res = await agent(srv, 'GET', '/usage');
      if (!res.ok) return; // an older agent without /usage
      ({ peers } = await res.json());
    } catch {
      return;
    }
    const seen = new Set();
    for (const [publicKey, total] of Object.entries(peers || {})) {
      const { rows: [dev] } = await db.query(
        'SELECT d.user_id, u.plan_id, u.plan_expires_at, u.email FROM devices d JOIN users u ON u.id = d.user_id WHERE d.wg_public_key = $1 AND d.revoked_at IS NULL', [publicKey]);
      if (!dev) continue;
      const { rows: [last] } = await db.query('SELECT total_bytes::float8 AS total FROM peer_usage WHERE server_id = $1 AND public_key = $2', [srv.id, publicKey]);
      await db.query('INSERT INTO peer_usage (server_id, public_key, total_bytes) VALUES ($1,$2,$3) ON CONFLICT (server_id, public_key) DO UPDATE SET total_bytes = $3', [srv.id, publicKey, total]);
      if (!last) continue; // first sight of an older peer: baseline only
      const delta = total >= last.total ? total - last.total : total; // counters restart with the server
      if (delta > 0) {
        await db.query('INSERT INTO usage_daily (user_id, day, tier, bytes) VALUES ($1,$2,$3,$4) ON CONFLICT (user_id, day, tier) DO UPDATE SET bytes = usage_daily.bytes + $4',
          [dev.user_id, today(), srv.tier, delta]);
      }
      seen.add(`${dev.user_id}`);
    }
    for (const userId of seen) await enforce(Number(userId), srv.tier);
  }

  let planOf = () => 'free';
  async function enforce(userId, tier) {
    const { rows: [user] } = await db.query('SELECT id, email, plan_id, plan_expires_at FROM users WHERE id = $1', [userId]);
    if (!user) return;
    const cap = capBytes(await rules(), tier, planOf(user));
    if (cap == null || (await usedToday(userId, tier)) < cap) return;
    const { rows } = await db.query('SELECT wg_public_key FROM devices WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
    const servers = (await registry()).filter((s) => s.tier === tier && usable(s));
    for (const d of rows) for (const srv of servers) await removePeerFrom(srv, d.wg_public_key);
  }

  let sampling = false;
  async function sample() {
    if (sampling) return;
    sampling = true;
    try {
      const list = (await registry()).filter(usable);
      await Promise.all(list.map(async (srv) => {
        const s = await nodeStatus(srv);
        statusCache.set(srv.id, { at: Date.now(), status: s });
        const { rows: [prev] } = await db.query('SELECT ok FROM server_samples WHERE server_id = $1 ORDER BY at DESC LIMIT 1', [srv.id]);
        await db.query('INSERT INTO server_samples (server_id, ok, cpu_pct, mem_pct, active, rx_bytes, tx_bytes) VALUES ($1,$2,$3,$4,$5,$6,$7)',
          [srv.id, Boolean(s), s?.cpuPct ?? null, s?.memUsedPct ?? null, s?.wgActivePeers ?? null, s?.rxBytes ?? null, s?.txBytes ?? null]);
        if (prev ? prev.ok !== Boolean(s) : !s) await logEvent(srv.id, s ? 'online' : 'offline', s ? null : 'health check failed');
      }));
      for (const srv of list) await meter(srv);
      await db.query(`DELETE FROM server_samples WHERE at < now() - make_interval(days => ${KEEP_DAYS})`);
      await db.query(`DELETE FROM server_events WHERE at < now() - make_interval(days => ${KEEP_DAYS})`);
    } finally {
      sampling = false;
    }
  }

  // ---------- admin ----------
  async function overview() {
    const list = await registry();
    const stats = await db.query(`
      SELECT server_id,
        count(*) FILTER (WHERE at > now() - interval '7 days')::int AS n,
        count(*) FILTER (WHERE ok AND at > now() - interval '7 days')::int AS up,
        coalesce(sum(bytes) FILTER (WHERE at > date_trunc('day', now())), 0)::float8 AS day_bytes,
        coalesce(sum(bytes) FILTER (WHERE at > now() - interval '30 days'), 0)::float8 AS month_bytes
      FROM (
        SELECT server_id, at, ok,
          greatest((rx_bytes + tx_bytes) - lag(rx_bytes + tx_bytes) OVER (PARTITION BY server_id ORDER BY at), 0) AS bytes
        FROM server_samples
      ) s GROUP BY server_id`);
    const fails = await db.query("SELECT server_id, count(*)::int AS n FROM server_events WHERE kind = 'connect_failed' AND at > now() - interval '24 hours' GROUP BY server_id");
    const byId = new Map(stats.rows.map((r) => [r.server_id, r]));
    const failed = new Map(fails.rows.map((r) => [r.server_id, r.n]));
    const servers = await Promise.all(list.map(async (srv) => {
      const s = usable(srv) ? await cachedStatus(srv) : null;
      const d = describe(srv, s);
      const t = byId.get(srv.id);
      const users = srv.tier === 'dedicated'
        ? (await db.query('SELECT u.email FROM dedicated_access d JOIN users u ON u.id = d.user_id WHERE d.server_id = $1 ORDER BY u.email', [srv.id])).rows.map((r) => r.email)
        : [];
      return {
        id: srv.id, city: srv.city, country: srv.country, flag: srv.flag, tier: srv.tier, provider: srv.provider,
        enabled: srv.enabled, fromConfig: srv.fromConfig, statusHost: srv.statusHost, statusPort: srv.statusPort,
        wgHost: srv.wgHost, wgPort: srv.wgPort, hasPublicKey: Boolean(srv.wgPublicKey), maxPeers: srv.maxPeers,
        maintenanceFrom: srv.maintenanceFrom, maintenanceUntil: srv.maintenanceUntil, maintenanceNote: srv.maintenanceNote,
        state: !srv.enabled ? 'DISABLED' : !usable(srv) ? 'SETUP' : d.state,
        cpuPct: s?.cpuPct ?? null, memPct: s?.memUsedPct ?? null, activeDevices: d.active, capacityPct: d.capacityPct,
        uptime7dPct: t?.n ? Math.round((t.up / t.n) * 1000) / 10 : null,
        bytesToday: t?.day_bytes ?? 0, bytes30d: t?.month_bytes ?? 0,
        failures24h: failed.get(srv.id) ?? 0,
        users,
      };
    }));
    const count = (f) => servers.filter(f).length;
    const sum = (k) => servers.reduce((n, s) => n + (s[k] || 0), 0);
    const countries = {};
    for (const s of servers) countries[s.country] = (countries[s.country] || 0) + 1;
    return {
      totals: {
        servers: servers.length, free: count((s) => s.tier === 'free'), vip: count((s) => s.tier === 'vip'), dedicated: count((s) => s.tier === 'dedicated'),
        online: count((s) => s.state === 'AVAILABLE' || s.state === 'FULL'), offline: count((s) => s.state === 'OFFLINE'),
        maintenance: count((s) => s.state === 'MAINTENANCE'), disabled: count((s) => s.state === 'DISABLED'),
        activeDevices: sum('activeDevices'), bytesToday: sum('bytesToday'), bytes30d: sum('bytes30d'), failures24h: sum('failures24h'),
      },
      countries,
      servers,
    };
  }

  function deployCommand(srv, statusKey) {
    const apiIp = env.API_PUBLIC_IP || '<public IP of the Royal-VPN API server>';
    const vars = { API_IP: apiIp, ID: srv.id, CITY: srv.city, COUNTRY: srv.country, FLAG: srv.flag, STATUS_KEY: statusKey, AGENT_PORT: srv.statusPort, WG_PORT: srv.wgPort };
    return `sudo ${Object.entries(vars).map(([k, v]) => `${k}=${shellQuote(v)}`).join(' ')} bash setup.sh`;
  }
  const newStatusKey = () => crypto.randomBytes(30).toString('base64url');

  async function writeRow(id, fields) {
    const cols = Object.keys(fields);
    const params = [id, ...cols.map((c) => fields[c])];
    await db.query(
      `INSERT INTO vpn_servers (id${cols.map((c) => `, ${c}`).join('')}) VALUES (${params.map((_, i) => `$${i + 1}`).join(', ')})
       ON CONFLICT (id) DO UPDATE SET ${[...cols.map((c) => `${c} = EXCLUDED.${c}`), 'updated_at = now()'].join(', ')}`,
      params
    );
    invalidate();
  }

  function adminRouter() {
    const r = express.Router();
    const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch((e) => (e.status ? res.status(e.status).json({ error: e.message }) : next(e)));
    const mustFind = async (id) => {
      const s = await find(id);
      if (!s) throw Object.assign(new Error('Server not found.'), { status: 404 });
      return s;
    };

    r.get('/fleet', wrap(async (_req, res) => res.json(await overview())));

    r.post('/servers', wrap(async (req, res) => {
      const id = String(req.body?.id || '').trim().toLowerCase();
      if (!ID_RE.test(id)) return res.status(400).json({ error: 'Use a short id of letters, numbers and dashes, e.g. lag1.' });
      const body = { tier: 'free', flag: '🌍', ...req.body };
      body.wgHost = body.wgHost || body.statusHost;
      const fields = parseServerFields(body);
      for (const [col, label] of [['city', 'City'], ['country', 'Country'], ['status_host', 'Server IP']]) {
        if (!fields[col]) return res.status(400).json({ error: `${label} is required.` });
      }
      // A deleted id may be reused; an id that is live, or in the server configuration, may not.
      const taken = (await find(id)) || envServers.some((s) => s.id === id);
      if (taken) return res.status(409).json({ error: 'A server with that id already exists.' });
      await db.query('DELETE FROM vpn_servers WHERE id = $1', [id]);
      await db.query('DELETE FROM dedicated_access WHERE server_id = $1', [id]);
      const statusKey = newStatusKey();
      await writeRow(id, { ...fields, status_key_enc: box.seal(statusKey) });
      await logEvent(id, 'admin', `added by ${req.user.email}`);
      const srv = await find(id);
      res.status(201).json({ id, deployCommand: deployCommand(srv, statusKey) });
    }));

    r.patch('/servers/:id', wrap(async (req, res) => {
      const srv = await mustFind(req.params.id);
      const fields = parseServerFields(req.body || {});
      if (!Object.keys(fields).length) return res.status(400).json({ error: 'Nothing to change.' });
      // For a server from the configuration, a cleared field falls back to the configured value.
      await writeRow(srv.id, fields);
      await logEvent(srv.id, 'admin', `${Object.keys(fields).join(', ')} changed by ${req.user.email}`);
      res.json({ ok: true });
    }));

    // Deleting hides the server and drops every device from it. Needs the id again as confirmation.
    r.delete('/servers/:id', wrap(async (req, res) => {
      const srv = await mustFind(req.params.id);
      if (req.body?.confirm !== srv.id) return res.status(400).json({ error: `Send confirm: "${srv.id}" to delete this server.` });
      const { rows } = await db.query('SELECT wg_public_key FROM devices WHERE revoked_at IS NULL');
      let removed = 0;
      if (srv.statusHost && srv.statusKey && (await nodeStatus(srv))) {
        for (const d of rows) if (await removePeerFrom(srv, d.wg_public_key)) removed++;
      }
      await writeRow(srv.id, { deleted_at: new Date() });
      await logEvent(srv.id, 'admin', `deleted by ${req.user.email}`);
      res.json({ ok: true, peersRemoved: removed });
    }));

    // A new agent key, e.g. to redeploy a server. The old one stops working once setup.sh runs again.
    r.post('/servers/:id/deploy-command', wrap(async (req, res) => {
      const srv = await mustFind(req.params.id);
      if (srv.fromConfig) return res.status(400).json({ error: 'This server comes from the server configuration. Redeploy it from there.' });
      const statusKey = newStatusKey();
      await writeRow(srv.id, { status_key_enc: box.seal(statusKey) });
      await logEvent(srv.id, 'admin', `new deploy command by ${req.user.email}`);
      res.json({ deployCommand: deployCommand(srv, statusKey) });
    }));

    // Reaches the agent. This does not prove a customer can build a tunnel: connect a phone for that.
    r.post('/servers/:id/test', wrap(async (req, res) => {
      const srv = await mustFind(req.params.id);
      if (!srv.statusHost || !srv.statusKey) return res.json({ ok: false, error: 'No agent address or key yet.' });
      const started = Date.now();
      const s = await nodeStatus(srv);
      if (!s) {
        await logEvent(srv.id, 'test', 'failed');
        return res.json({ ok: false, error: 'The agent did not answer. Check that setup ran and the firewall allows the API server.' });
      }
      const latencyMs = Date.now() - started;
      let keySaved = false;
      if (s.publicKey && !srv.wgPublicKey && WG_KEY_RE.test(s.publicKey)) {
        await writeRow(srv.id, { wg_public_key: s.publicKey });
        keySaved = true;
      }
      await logEvent(srv.id, 'test', `ok in ${latencyMs} ms`);
      res.json({
        ok: true, latencyMs, keySaved,
        keyMatches: s.publicKey && srv.wgPublicKey ? s.publicKey === srv.wgPublicKey : null,
        activeDevices: s.wgActivePeers ?? null, memPct: s.memUsedPct ?? null, cpuPct: s.cpuPct ?? null,
      });
    }));

    r.get('/servers/:id/events', wrap(async (req, res) => {
      const { rows } = await db.query('SELECT at, kind, detail FROM server_events WHERE server_id = $1 ORDER BY at DESC, id DESC LIMIT 100', [req.params.id]);
      res.json({ events: rows });
    }));

    r.post('/servers/:id/users', wrap(async (req, res) => {
      const srv = await mustFind(req.params.id);
      const { rows: [u] } = await db.query('SELECT id FROM users WHERE email = $1', [String(req.body?.email || '').trim().toLowerCase()]);
      if (!u) return res.status(404).json({ error: 'No account with that email.' });
      if (req.body?.remove) {
        await db.query('DELETE FROM dedicated_access WHERE user_id = $1 AND server_id = $2', [u.id, srv.id]);
        if (srv.tier === 'dedicated') {
          const { rows } = await db.query('SELECT wg_public_key FROM devices WHERE user_id = $1 AND revoked_at IS NULL', [u.id]);
          for (const d of rows) await removePeerFrom(srv, d.wg_public_key);
        }
      } else {
        await db.query('INSERT INTO dedicated_access (user_id, server_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [u.id, srv.id]);
      }
      res.json({ ok: true });
    }));

    r.get('/rules', wrap(async (_req, res) => res.json({ rules: await rules() })));
    r.put('/rules', wrap(async (req, res) => {
      const next = structuredClone(await rules());
      const b = req.body || {};
      const plans = (v) => Array.isArray(v) && v.every((p) => PLAN_IDS.includes(p));
      if ('vipPlans' in b) {
        if (b.vipPlans !== null && !plans(b.vipPlans)) return res.status(400).json({ error: 'vipPlans must be a list of plan ids, or null for any paid plan.' });
        next.vipPlans = b.vipPlans;
      }
      if ('dedicatedPlans' in b) {
        if (!plans(b.dedicatedPlans)) return res.status(400).json({ error: 'dedicatedPlans must be a list of plan ids.' });
        next.dedicatedPlans = b.dedicatedPlans;
      }
      for (const [tier, v] of Object.entries(b.dailyMb || {})) {
        if (!TIERS.includes(tier) || (v !== null && !(Number.isInteger(v) && v >= 1 && v <= 10000000))) {
          return res.status(400).json({ error: 'Daily allowances are whole megabytes, or null for unlimited.' });
        }
        next.dailyMb[tier] = v;
      }
      await db.query('INSERT INTO vpn_rules (id, rules) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET rules = $1, updated_at = now()', [JSON.stringify(next)]);
      invalidate();
      res.json({ rules: next });
    }));

    return r;
  }

  return {
    SCHEMA, registry, find, publicServers, admit, registerPeer, removePeer, sample, adminRouter, rules, usedToday, capBytes,
    dedicatedIds: async (userId, planId) => {
      const list = (await registry()).filter((s) => s.tier === 'dedicated');
      const allowed = await Promise.all(list.map(async (s) => ((await mayUse(userId, planId, s)) ? s.id : null)));
      return new Set(allowed.filter(Boolean));
    },
    setPlanResolver: (fn) => { planOf = fn; },
  };
}

module.exports = { createFleet, SCHEMA, TIERS };
