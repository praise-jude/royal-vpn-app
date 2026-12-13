// Server fleet tests (server/fleet.js) against PGlite and fake exit-server agents. Run: npm run test:api
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const express = require('express');
const { createApi } = require('./api');

const KEY = (n) => crypto.createHash('sha256').update(String(n)).digest('base64');
const GB = 1024 ** 3;

async function setup() {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite();
  // One fake agent per host; tests change its fields to simulate load, traffic and outages.
  const agents = {};
  const agent = (host) => (agents[host] ??= { down: false, active: 1, cpu: 10, mem: 20, usage: {}, calls: [], rx: 0, key: KEY(`server-${host}`), statusKey: null });
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(url);
    const a = agent(u.hostname);
    if (a.down) throw new Error('unreachable');
    a.statusKey = opts.headers['x-royal-status-key'];
    const json = (b) => new Response(JSON.stringify(b), { status: 200 });
    if (u.pathname === '/status') return json({ memUsedPct: a.mem, cpuPct: a.cpu, wgActivePeers: a.active, rxBytes: a.rx, txBytes: 0, publicKey: a.key });
    if (u.pathname === '/usage') return json({ peers: a.usage });
    const { publicKey } = JSON.parse(opts.body);
    a.calls.push([opts.method, publicKey]);
    return json({ address: '10.66.0.9' });
  };
  const env = {
    JWT_SECRET: 'x'.repeat(40), ADMIN_EMAILS: 'admin@royal.test', PLAN_PRO_NGN: '6000', PLAN_FREE_DEVICES: '3', API_PUBLIC_IP: '192.0.2.1',
    REAL_SERVERS: JSON.stringify([{ id: 'nyc', city: 'New York', country: 'United States', flag: '🇺🇸', statusHost: 'nyc-agent', statusKey: 'config-key', wgHost: 'nyc.example', wgPublicKey: KEY('server-nyc-agent') }]),
  };
  const app = express();
  const api = createApi({ db, env, fetchImpl, payments: null, dnsLookup: async () => [] });
  app.use('/api', api);
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const call = async (method, path, body, token) => {
    const r = await fetch(base + path, {
      method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  };
  const signup = async (email) => (await call('POST', '/auth/signup', { email, password: 'password123' })).body.token;
  const admin = await signup('admin@royal.test');
  const list = async (token) => (await call('GET', '/servers', undefined, token)).body.servers;
  const connect = (token, serverId, n = 1) => call('POST', '/vpn/server-config', { publicKey: KEY(n), serverId }, token);
  return { call, signup, admin, list, connect, agent, api, db, close: () => server.close() };
}

test('admin adds a server: secrets stay server-side, public key is learned from the agent', async () => {
  const t = await setup();
  try {
    const user = await t.signup('u@x.co');
    const add = { id: 'lag1', city: 'Lagos', country: 'Nigeria', flag: '🇳🇬', statusHost: 'lagos-agent' };
    assert.equal((await t.call('POST', '/admin/servers', add, user)).status, 403);
    assert.equal((await t.call('POST', '/admin/servers', add)).status, 401);
    assert.equal((await t.call('POST', '/admin/servers', { ...add, city: 'La"gos' }, t.admin)).status, 400);
    assert.equal((await t.call('POST', '/admin/servers', { ...add, statusHost: 'a/b?c' }, t.admin)).status, 400);
    assert.equal((await t.call('POST', '/admin/servers', { ...add, id: 'nyc' }, t.admin)).status, 409);

    const made = await t.call('POST', '/admin/servers', { ...add, city: "N'Djamena" }, t.admin);
    assert.equal(made.status, 201);
    const statusKey = made.body.deployCommand.match(/STATUS_KEY='([^']+)'/)[1];
    assert.match(statusKey, /^[A-Za-z0-9_-]{40}$/);
    assert.ok(made.body.deployCommand.includes(`CITY='N'\\''Djamena'`), 'shell-quoted');
    const stored = (await t.db.query("SELECT status_key_enc FROM vpn_servers WHERE id = 'lag1'")).rows[0].status_key_enc;
    assert.ok(!stored.includes(statusKey), 'key is encrypted at rest');

    // Not offered to customers until its WireGuard key is known.
    assert.equal((await t.list()).find((s) => s.id === 'lag1').status, 'COMING SOON');
    const tested = await t.call('POST', '/admin/servers/lag1/test', {}, t.admin);
    assert.deepEqual([tested.body.ok, tested.body.keySaved], [true, true]);
    assert.equal(t.agent('lagos-agent').statusKey, statusKey);

    const lagos = (await t.list()).filter((s) => s.id === 'lag1');
    assert.equal(lagos.length, 1, 'replaces the planned placeholder');
    assert.equal(lagos[0].status, 'AVAILABLE');
    for (const secret of ['statusKey', 'statusHost', 'wgPublicKey']) assert.ok(!(secret in lagos[0]));
    const fleet = (await t.call('GET', '/admin/fleet', undefined, t.admin)).body;
    assert.ok(!JSON.stringify(fleet).includes(statusKey));
    assert.equal((await t.connect(user, 'lag1')).body.serverPublicKey, KEY('server-lagos-agent'));
  } finally { t.close(); }
});

test('disable, maintenance, capacity and outages stop new connections; delete needs confirmation', async () => {
  const t = await setup();
  try {
    const user = await t.signup('u@x.co');
    assert.equal((await t.connect(user, 'nyc')).status, 200);

    await t.call('PATCH', '/admin/servers/nyc', { maxPeers: 2 }, t.admin);
    t.agent('nyc-agent').active = 2;
    await t.api.sample();
    assert.equal((await t.list())[0].status, 'FULL');
    assert.equal((await t.list())[0].capacityPct, 100);
    assert.equal((await t.connect(user, 'nyc')).status, 200, 'a device already on the server may reconnect');
    const full = await t.connect(user, 'nyc', 2);
    assert.deepEqual([full.status, full.body.retry], [503, true]);
    t.agent('nyc-agent').active = 0;

    await t.call('PATCH', '/admin/servers/nyc', { maintenanceFrom: new Date(Date.now() - 1000).toISOString(), maintenanceNote: 'Upgrading' }, t.admin);
    await t.api.sample();
    assert.equal((await t.list())[0].status, 'MAINTENANCE');
    assert.equal((await t.list())[0].maintenance.note, 'Upgrading');
    assert.equal((await t.connect(user, 'nyc')).body.error, 'Upgrading');
    await t.call('PATCH', '/admin/servers/nyc', { maintenanceFrom: null }, t.admin);

    t.agent('nyc-agent').down = true;
    await t.api.sample();
    assert.equal((await t.list())[0].status, 'OFFLINE');
    assert.equal((await t.connect(user, 'nyc')).status, 502);
    t.agent('nyc-agent').down = false;
    await t.api.sample();
    assert.equal((await t.list())[0].status, 'AVAILABLE', 'restored by itself');
    const events = (await t.call('GET', '/admin/servers/nyc/events', undefined, t.admin)).body.events.map((e) => e.kind);
    for (const kind of ['offline', 'online', 'connect_failed', 'admin']) assert.ok(events.includes(kind), kind);

    await t.call('PATCH', '/admin/servers/nyc', { enabled: false }, t.admin);
    assert.ok(!(await t.list()).some((s) => s.id === 'nyc'));
    assert.equal((await t.connect(user, 'nyc')).status, 404);
    await t.call('PATCH', '/admin/servers/nyc', { enabled: true }, t.admin);
    assert.equal((await t.connect(user, 'nyc')).status, 200);

    assert.equal((await t.call('DELETE', '/admin/servers/nyc', {}, t.admin)).status, 400);
    const gone = await t.call('DELETE', '/admin/servers/nyc', { confirm: 'nyc' }, t.admin);
    assert.ok(gone.body.peersRemoved >= 1);
    assert.ok(!(await t.list()).some((s) => s.id === 'nyc'));
  } finally { t.close(); }
});

test('access rules: VIP and dedicated servers, changed without an app update', async () => {
  const t = await setup();
  try {
    const user = await t.signup('u@x.co');
    await t.call('PATCH', '/admin/servers/nyc', { tier: 'vip' }, t.admin);
    assert.equal((await t.list())[0].vip, true);
    assert.equal((await t.connect(user, 'nyc')).status, 403);
    assert.equal((await t.call('PUT', '/admin/rules', { vipPlans: ['free', 'vip'] }, t.admin)).status, 200);
    assert.equal((await t.connect(user, 'nyc')).status, 200);
    assert.equal((await t.call('PUT', '/admin/rules', { vipPlans: ['gold'] }, t.admin)).status, 400);

    await t.call('PATCH', '/admin/servers/nyc', { tier: 'dedicated' }, t.admin);
    assert.ok(!(await t.list(user)).some((s) => s.id === 'nyc'), 'hidden from others');
    assert.ok(!(await t.list()).some((s) => s.id === 'nyc'));
    assert.equal((await t.connect(user, 'nyc')).status, 403);
    assert.equal((await t.call('POST', '/admin/servers/nyc/users', { email: 'U@x.co' }, t.admin)).status, 200);
    assert.ok((await t.list(user)).some((s) => s.id === 'nyc'));
    assert.ok(!(await t.list()).some((s) => s.id === 'nyc'));
    assert.equal((await t.connect(user, 'nyc')).status, 200);
    await t.call('POST', '/admin/servers/nyc/users', { email: 'u@x.co', remove: true }, t.admin);
    assert.equal((await t.connect(user, 'nyc')).status, 403);
  } finally { t.close(); }
});

test('daily allowance: unlimited by default; when set, metered and enforced for free users only', async () => {
  const t = await setup();
  try {
    const user = await t.signup('u@x.co');
    const nyc = t.agent('nyc-agent');
    assert.equal((await t.connect(user, 'nyc')).body.remainingBytes, null);
    nyc.usage = { [KEY(1)]: 5 * GB };
    await t.api.sample();
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM usage_daily')).rows[0].n, 0, 'no per-user data while unlimited');
    assert.deepEqual((await t.call('GET', '/usage', undefined, user)).body.tiers, []);
    nyc.usage = {};

    await t.call('PUT', '/admin/rules', { dailyMb: { free: 100 } }, t.admin);
    assert.equal((await t.connect(user, 'nyc')).body.remainingBytes, 100 * 1024 * 1024);
    nyc.usage = { [KEY(1)]: 40 * 1024 * 1024 };
    await t.api.sample();
    assert.equal((await t.call('GET', '/usage', undefined, user)).body.tiers[0].usedBytes, 40 * 1024 * 1024);
    nyc.usage = { [KEY(1)]: 10 * 1024 * 1024 }; // server restarted: counters began again
    await t.api.sample();
    assert.equal((await t.call('GET', '/usage', undefined, user)).body.tiers[0].usedBytes, 50 * 1024 * 1024);
    nyc.calls.length = 0;
    nyc.usage = { [KEY(1)]: 200 * 1024 * 1024 };
    await t.api.sample();
    assert.ok(nyc.calls.some(([m, k]) => m === 'DELETE' && k === KEY(1)), 'cut off at the server');
    assert.match((await t.connect(user, 'nyc')).body.error, /allowance/);

    await t.db.query("UPDATE users SET plan_id = 'pro', plan_expires_at = now() + interval '1 day' WHERE email = 'u@x.co'");
    assert.equal((await t.connect(user, 'nyc')).status, 200, 'paid users are not held to the free cap');
  } finally { t.close(); }
});

test('admin overview: totals, bandwidth from samples, uptime', async () => {
  const t = await setup();
  try {
    const nyc = t.agent('nyc-agent');
    nyc.rx = 1000;
    await t.api.sample();
    nyc.rx = 5000;
    await t.api.sample();
    nyc.down = true;
    await t.api.sample();
    const f = (await t.call('GET', '/admin/fleet', undefined, t.admin)).body;
    assert.equal(f.totals.servers, 1);
    assert.equal(f.totals.free, 1);
    assert.equal(f.servers[0].uptime7dPct, 66.7);
    assert.equal(f.servers[0].bytes30d, 4000);
    assert.deepEqual(f.countries, { 'United States': 1 });
  } finally { t.close(); }
});
