// API tests against an in-memory Postgres (PGlite). Run: npm run test:api
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const express = require('express');
const { createApi } = require('./api');

const KEY = (n) => crypto.createHash('sha256').update(String(n)).digest('base64'); // 44 chars, valid WG key shape
const SECRET = 'sk_test_royal';

async function setup({ withPayments = true, env: extraEnv = {} } = {}) {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite();
  const peers = [];
  const fetchImpl = async (url, opts = {}) => {
    if (url.endsWith('/status')) return new Response(JSON.stringify({ memUsedPct: 20, wgActivePeers: 3 }), { status: 200 });
    if (url.endsWith('/peer')) { peers.push([opts.method, JSON.parse(opts.body).publicKey]); return new Response(JSON.stringify({ address: '10.66.0.9' }), { status: 200 }); }
    throw new Error(`unexpected fetch ${url}`);
  };
  const charges = new Map();
  const payments = withPayments ? {
    async initialize({ amountKobo, reference }) { charges.set(reference, { amountKobo, paid: false }); return { checkoutUrl: `https://checkout.test/${reference}` }; },
    async verify(reference) { const c = charges.get(reference); return { paid: !!c?.paid, amountKobo: c?.paidKobo ?? c?.amountKobo, currency: 'NGN', providerTxnId: `tx-${reference}` }; },
    verifyWebhook(sig, body) { return sig === crypto.createHmac('sha256', SECRET).update(JSON.stringify(body?.data ?? null)).digest('hex'); },
  } : null;
  const env = {
    JWT_SECRET: 'x'.repeat(40), PLAN_PRO_NGN: '6000', PLAN_VIP_NGN: '20000', PLAN_FREE_DEVICES: '1',
    REAL_SERVERS: JSON.stringify([
      { id: 'nyc', city: 'New York', country: 'United States', flag: '🇺🇸', statusHost: 'n', statusKey: 'k', wgHost: 'nyc.example', wgPublicKey: KEY('srv') },
      { id: 'vip1', city: 'London', country: 'United Kingdom', flag: '🇬🇧', vip: true, statusHost: 'l', statusKey: 'k', wgHost: 'lon.example', wgPublicKey: KEY('srv2') },
    ]),
    GRANDFATHERED_EMAILS: 'boss@royal.test',
    ...extraEnv,
  };
  const app = express();
  app.set('trust proxy', 'loopback');
  const dnsLookup = async (host) => (host === 'nyc.example' ? [{ address: '198.51.100.20' }] : []);
  app.use('/api', createApi({ db, env, fetchImpl, payments, dnsLookup }));
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const call = async (method, path, body, token, headers = {}) => {
    const r = await fetch(base + path, {
      method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  };
  return { call, base, charges, peers, db, close: () => server.close() };
}

test('signup, login, me; bad input and duplicates rejected', async () => {
  const t = await setup();
  try {
    assert.equal((await t.call('POST', '/auth/signup', { email: 'nope', password: 'longenough' })).status, 400);
    assert.equal((await t.call('POST', '/auth/signup', { email: 'a@b.co', password: 'short' })).status, 400);
    const s = await t.call('POST', '/auth/signup', { email: 'Ada@Example.com', password: 'correct-horse' });
    assert.equal(s.status, 200);
    assert.equal(s.body.user.email, 'ada@example.com');
    assert.equal(s.body.user.planId, 'free');
    assert.equal((await t.call('POST', '/auth/signup', { email: 'ada@example.com', password: 'correct-horse' })).status, 409);
    assert.equal((await t.call('POST', '/auth/login', { email: 'ada@example.com', password: 'wrong-password' })).status, 401);
    const l = await t.call('POST', '/auth/login', { email: 'ADA@example.com', password: 'correct-horse' });
    assert.equal(l.status, 200);
    assert.equal((await t.call('GET', '/auth/me', undefined, l.body.token)).body.user.email, 'ada@example.com');
    assert.equal((await t.call('GET', '/auth/me', undefined, 'garbage')).status, 401);
  } finally { t.close(); }
});

test('servers list shows live and coming-soon locations', async () => {
  const t = await setup();
  try {
    const r = await t.call('GET', '/servers');
    const nyc = r.body.servers.find((s) => s.id === 'nyc');
    assert.equal(nyc.status, 'AVAILABLE');
    assert.equal(nyc.activeUsers, 3);
    assert.ok(!('statusKey' in nyc) && !('statusHost' in nyc), 'node secrets must not leak');
    assert.ok(r.body.servers.some((s) => s.status === 'COMING SOON'));
  } finally { t.close(); }
});

test('device limit, VIP-only server, revoke', async () => {
  const t = await setup();
  try {
    const { token } = (await t.call('POST', '/auth/signup', { email: 'f@x.co', password: 'password1' })).body;
    assert.equal((await t.call('POST', '/vpn/server-config', { publicKey: 'bad', serverId: 'nyc' }, token)).status, 400);
    assert.equal((await t.call('POST', '/vpn/server-config', { publicKey: KEY(1), serverId: 'vip1' }, token)).status, 403);
    const ok = await t.call('POST', '/vpn/server-config', { publicKey: KEY(1), serverId: 'nyc', deviceName: 'Pixel', platform: 'android' }, token);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.clientAddress, '10.66.0.9/32');
    assert.equal(ok.body.endpoint, 'nyc.example:51820');
    // same device reconnecting doesn't use another slot
    assert.equal((await t.call('POST', '/vpn/server-config', { publicKey: KEY(1), serverId: 'nyc' }, token)).status, 200);
    const second = await t.call('POST', '/vpn/server-config', { publicKey: KEY(2), serverId: 'nyc' }, token);
    assert.equal(second.status, 403);
    assert.ok(second.body.upgrade);
    // another account can't take over this device's key
    const other = (await t.call('POST', '/auth/signup', { email: 'g@x.co', password: 'password1' })).body.token;
    assert.equal((await t.call('POST', '/vpn/server-config', { publicKey: KEY(1), serverId: 'nyc' }, other)).status, 409);

    const list = await t.call('GET', `/devices?publicKey=${encodeURIComponent(KEY(1))}`, undefined, token);
    assert.equal(list.body.devices.length, 1);
    assert.equal(list.body.devices[0].thisDevice, true);
    assert.equal((await t.call('DELETE', `/devices/${list.body.devices[0].id}`, undefined, other)).status, 404);
    const rev = await t.call('DELETE', `/devices/${list.body.devices[0].id}`, undefined, token);
    assert.equal(rev.status, 200);
    assert.ok(t.peers.some(([m, k]) => m === 'DELETE' && k === KEY(1)));
    assert.equal((await t.call('POST', '/vpn/server-config', { publicKey: KEY(2), serverId: 'nyc' }, token)).status, 200);
  } finally { t.close(); }
});

test('payment: server-side price, verify upgrades, amount mismatch refused', async () => {
  const t = await setup();
  try {
    const { token } = (await t.call('POST', '/auth/signup', { email: 'p@x.co', password: 'password1' })).body;
    assert.equal((await t.call('POST', '/payments/initialize', { planId: 'free' }, token)).status, 400);
    assert.equal((await t.call('POST', '/payments/initialize', { planId: 'family' }, token)).status, 400); // no price set
    const init = await t.call('POST', '/payments/initialize', { planId: 'pro', amountNaira: 1 }, token);
    assert.equal(init.status, 200);
    const ref = init.body.reference;
    assert.equal(t.charges.get(ref).amountKobo, 600000);
    assert.equal((await t.call('GET', `/payments/verify/${ref}`, undefined, token)).body.paid, false);

    t.charges.get(ref).paid = true;
    const v = await t.call('GET', `/payments/verify/${ref}`, undefined, token);
    assert.equal(v.body.paid, true);
    assert.equal(v.body.user.planId, 'pro');
    assert.equal(v.body.user.deviceLimit, 3);
    assert.ok(new Date(v.body.user.planExpiresAt) > new Date(Date.now() + 29 * 864e5));

    // someone else can't look at this payment
    const other = (await t.call('POST', '/auth/signup', { email: 'q@x.co', password: 'password1' })).body.token;
    assert.equal((await t.call('GET', `/payments/verify/${ref}`, undefined, other)).status, 404);

    // a charge paid for less than the price is never accepted
    const cheap = (await t.call('POST', '/payments/initialize', { planId: 'vip' }, other)).body.reference;
    Object.assign(t.charges.get(cheap), { paid: true, paidKobo: 100 });
    assert.equal((await t.call('GET', `/payments/verify/${cheap}`, undefined, other)).status, 409);
    assert.equal((await t.call('GET', '/auth/me', undefined, other)).body.user.planId, 'free');
  } finally { t.close(); }
});

test('webhook: bad signature rejected, valid one upgrades once', async () => {
  const t = await setup();
  try {
    const { token } = (await t.call('POST', '/auth/signup', { email: 'w@x.co', password: 'password1' })).body;
    const ref = (await t.call('POST', '/payments/initialize', { planId: 'vip' }, token)).body.reference;
    const body = { event: 'charge.success', data: { reference: ref, amount: 1 } };
    const sig = crypto.createHmac('sha256', SECRET).update(JSON.stringify(body.data)).digest('hex');
    assert.equal((await t.call('POST', '/payments/korapay/webhook', body, null, { 'x-korapay-signature': 'nope' })).status, 401);
    // not paid yet at Korapay: ask for a retry, and the retry is not dropped as a duplicate
    assert.equal((await t.call('POST', '/payments/korapay/webhook', body, null, { 'x-korapay-signature': sig })).status, 503);
    t.charges.get(ref).paid = true;
    assert.equal((await t.call('POST', '/payments/korapay/webhook', body, null, { 'x-korapay-signature': sig })).status, 200);
    assert.equal((await t.call('POST', '/payments/korapay/webhook', body, null, { 'x-korapay-signature': sig })).body.duplicate, true);
    assert.equal((await t.call('GET', '/auth/me', undefined, token)).body.user.planId, 'vip');
  } finally { t.close(); }
});

test('leak test: reports the visitor IP and whether it is a Royal-VPN exit', async () => {
  const t = await setup();
  try {
    const plain = await t.call('GET', '/ip', undefined, null, { 'cf-connecting-ip': '203.0.113.7', 'cf-ipcountry': 'NG' });
    assert.deepEqual([plain.body.ip, plain.body.protected, plain.body.country], ['203.0.113.7', false, 'NG']);
    const viaVpn = await t.call('GET', '/ip', undefined, null, { 'cf-connecting-ip': '198.51.100.20' });
    assert.equal(viaVpn.body.protected, true);
    assert.equal(viaVpn.body.server.city, 'New York');
  } finally { t.close(); }
});

test('cross-origin: web front ends may call the API, without cookies', async () => {
  const t = await setup();
  try {
    const pre = await fetch(`${t.base}/auth/me`, { method: 'OPTIONS', headers: { origin: 'https://web.example' } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), '*');
    assert.match(pre.headers.get('access-control-allow-headers'), /authorization/);
    const ip = await fetch(`${t.base}/ip`);
    assert.equal(ip.headers.get('access-control-allow-origin'), '*');
    assert.equal(ip.headers.get('access-control-allow-credentials'), null);
  } finally { t.close(); }
});

test('settings: JWT secret is generated once and kept; env and stored values win over defaults', async () => {
  const { loadSettings } = require('./settings');
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite();
  const a = await loadSettings(db, {});
  assert.ok(a.JWT_SECRET.length >= 64);
  assert.equal(a.PLAN_PRO_NGN, '6000');
  assert.equal(a.KORAPAY_SECRET_KEY, undefined);
  await db.query("INSERT INTO app_settings (key, value) VALUES ('REAL_SERVERS', '[1]'), ('PLAN_PRO_NGN', '7000')");
  const b = await loadSettings(db, { PLAN_VIP_NGN: '25000' });
  assert.equal(b.JWT_SECRET, a.JWT_SECRET, 'secret must survive restarts');
  assert.equal(b.REAL_SERVERS, '[1]');
  assert.equal(b.PLAN_PRO_NGN, '7000');
  assert.equal(b.PLAN_VIP_NGN, '25000');
});

test('grandfathered email is VIP; payments off returns 503', async () => {
  const t = await setup({ withPayments: false });
  try {
    const { body } = await t.call('POST', '/auth/signup', { email: 'boss@royal.test', password: 'password1' });
    assert.equal(body.user.planId, 'vip');
    const plans = await t.call('GET', '/plans');
    assert.equal(plans.body.paymentsEnabled, false);
    assert.equal(plans.body.plans.find((p) => p.id === 'pro').amountNaira, 6000);
    const u = (await t.call('POST', '/auth/signup', { email: 'x@y.co', password: 'password1' })).body.token;
    assert.equal((await t.call('POST', '/payments/initialize', { planId: 'pro' }, u)).status, 503);
  } finally { t.close(); }
});

test('delete account: needs the password, removes devices from the servers, erases the account', async () => {
  const t = await setup();
  try {
    const { token } = (await t.call('POST', '/auth/signup', { email: 'gone@example.com', password: 'password123' })).body;
    assert.equal((await t.call('POST', '/vpn/server-config', { publicKey: KEY('dev1'), serverId: 'nyc' }, token)).status, 200);
    assert.equal((await t.call('POST', '/auth/delete-account', { password: 'wrong-password' }, token)).status, 401);
    assert.equal((await t.call('POST', '/auth/delete-account', { password: 'password123' }, token)).status, 200);
    assert.ok(t.peers.some(([m, k]) => m === 'DELETE' && k === KEY('dev1')), 'device removed from the exit servers');
    assert.equal((await t.call('POST', '/auth/login', { email: 'gone@example.com', password: 'password123' })).status, 401);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM devices")).rows[0].n, 0);
  } finally { t.close(); }
});

test('sales: free trial, weekly plan, invite rewards once, vouchers single-use, admin only', async () => {
  const t = await setup({ env: { TRIAL_DAYS: '3', REFERRAL_DAYS: '7', PLAN_WEEKLY_NGN: '1500', ADMIN_EMAILS: 'boss@royal.test' } });
  try {
    // New account: 3-day Pro trial.
    const a = (await t.call('POST', '/auth/signup', { email: 'inviter@x.co', password: 'password1' })).body;
    assert.equal(a.user.planId, 'pro');
    assert.equal(a.user.trial, true);
    assert.ok(new Date(a.user.planExpiresAt) < new Date(Date.now() + 3.1 * 864e5));
    const plans = (await t.call('GET', '/plans')).body;
    assert.equal(plans.trialDays, 3);
    assert.deepEqual(plans.plans.find((p) => p.id === 'weekly'), { id: 'weekly', name: 'Pro Weekly', amountNaira: 1500, devices: 3, days: 7 });
    assert.ok(!plans.plans.some((p) => p.id === 'family'), 'plans without a price are hidden');

    // Invite code: a wrong code is refused, the right one links the accounts.
    const ref = (await t.call('GET', '/referral', undefined, a.token)).body;
    assert.match(ref.code, /^[A-Z2-9]{6}$/);
    assert.equal((await t.call('POST', '/auth/signup', { email: 'bad@x.co', password: 'password1', refCode: 'NOPE99' })).status, 400);
    const b = (await t.call('POST', '/auth/signup', { email: 'friend@x.co', password: 'password1', refCode: ref.code.toLowerCase() })).body;
    assert.equal((await t.call('GET', '/referral', undefined, a.token)).body.joined, 1);

    // Friend buys the weekly plan: 7 days + 7 bonus days; the inviter gets 7 days added to their plan. Once only.
    const aBefore = new Date((await t.call('GET', '/auth/me', undefined, a.token)).body.user.planExpiresAt);
    const r1 = (await t.call('POST', '/payments/initialize', { planId: 'weekly' }, b.token)).body.reference;
    assert.equal(t.charges.get(r1).amountKobo, 150000);
    t.charges.get(r1).paid = true;
    const v = (await t.call('GET', `/payments/verify/${r1}`, undefined, b.token)).body.user;
    assert.equal(v.planId, 'weekly');
    assert.equal(v.trial, false);
    assert.ok(new Date(v.planExpiresAt) > new Date(Date.now() + 13.9 * 864e5));
    const aAfter = new Date((await t.call('GET', '/auth/me', undefined, a.token)).body.user.planExpiresAt);
    assert.ok(aAfter - aBefore > 6.9 * 864e5);
    const r2 = (await t.call('POST', '/payments/initialize', { planId: 'weekly' }, b.token)).body.reference;
    t.charges.get(r2).paid = true;
    await t.call('GET', `/payments/verify/${r2}`, undefined, b.token);
    assert.equal(new Date((await t.call('GET', '/auth/me', undefined, a.token)).body.user.planExpiresAt).getTime(), aAfter.getTime(), 'rewarded once');

    // Vouchers: only admins make them; each works once.
    assert.equal((await t.call('POST', '/admin/vouchers', { planId: 'pro', count: 2 }, a.token)).status, 403);
    const boss = (await t.call('POST', '/auth/signup', { email: 'boss@royal.test', password: 'password1' })).body;
    assert.equal(boss.user.isAdmin, true);
    assert.equal(boss.user.lifetime, true);
    const made = (await t.call('POST', '/admin/vouchers', { planId: 'pro', count: 2, agent: 'Tunde' }, boss.token)).body;
    assert.equal(made.codes.length, 2);
    assert.match(made.codes[0], /^RV-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const c = (await t.call('POST', '/auth/signup', { email: 'buyer@x.co', password: 'password1' })).body;
    const red = await t.call('POST', '/vouchers/redeem', { code: made.codes[0].toLowerCase().replace(/-/g, ' ') }, c.token);
    assert.equal(red.status, 200);
    assert.equal(red.body.user.planId, 'pro');
    assert.equal(red.body.user.trial, false);
    assert.ok(new Date(red.body.user.planExpiresAt) > new Date(Date.now() + 29 * 864e5));
    assert.match((await t.call('POST', '/vouchers/redeem', { code: made.codes[0] }, b.token)).body.error, /already been used/);
    assert.match((await t.call('POST', '/vouchers/redeem', { code: 'RV-AAAA-AAAA' }, b.token)).body.error, /not valid/);
    assert.equal((await t.call('POST', '/vouchers/redeem', { code: made.codes[1] }, boss.token)).status, 400, 'lifetime VIP keeps codes for others');
    const batches = (await t.call('GET', '/admin/vouchers', undefined, boss.token)).body.batches;
    assert.equal(batches[0].used, 1);
    assert.equal(batches[0].agent, 'Tunde');
    const codes = (await t.call('GET', `/admin/vouchers/${batches[0].batch}`, undefined, boss.token)).body.codes;
    assert.equal(codes.find((x) => x.usedBy).usedBy, 'buyer@x.co');
    const stats = (await t.call('GET', '/admin/stats', undefined, boss.token)).body;
    assert.equal(stats.revenue30dNaira, 3000);
    assert.equal(stats.referralsPaid, 1);
    assert.equal((await t.call('GET', '/admin/stats', undefined, c.token)).status, 403);
  } finally { t.close(); }
});
