const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { createApi } = require('./api');

// Admin tools: customers, adding days, payments, cancelling voucher codes, agent totals.
test('admin tools', async (t) => {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite();
  const env = { JWT_SECRET: 'test-secret-test-secret-test-secret', ADMIN_EMAILS: 'boss@example.com', PLAN_PRO_NGN: '6000' };
  const app = express();
  app.use('/api', createApi({ db, env, payments: null }));
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((r) => server.once('listening', r));
  const call = async (path, { token, body } = {}) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: await r.json() };
  };
  const signup = async (email) => (await call('/auth/signup', { body: { email, password: 'test-pass-123' } })).body.token;
  const boss = await signup('boss@example.com');
  const buyer = await signup('buyer_1@example.com');

  await t.test('customers are refused', async () => {
    for (const path of ['/admin/customers', '/admin/payments', '/admin/agents']) assert.equal((await call(path, { token: buyer })).status, 403);
    assert.equal((await call('/admin/vouchers/x/cancel', { token: buyer, body: {} })).status, 403);
    assert.equal((await call('/admin/customers/1/days', { token: buyer, body: { planId: 'pro', days: 5 } })).status, 403);
  });

  await t.test('search treats _ and % as ordinary characters', async () => {
    assert.equal((await call('/admin/customers?q=buyer_1', { token: boss })).body.customers.length, 1);
    assert.equal((await call('/admin/customers?q=%25', { token: boss })).body.customers.length, 0);
  });

  await t.test('adding days upgrades, then extends', async () => {
    const [c] = (await call('/admin/customers?q=buyer', { token: boss })).body.customers;
    const first = await call(`/admin/customers/${c.id}/days`, { token: boss, body: { planId: 'pro', days: 30 } });
    assert.equal(first.body.customer.planId, 'pro');
    const second = await call(`/admin/customers/${c.id}/days`, { token: boss, body: { planId: 'pro', days: 10 } });
    const added = new Date(second.body.customer.planExpiresAt) - new Date(first.body.customer.planExpiresAt);
    assert.equal(Math.round(added / 86400000), 10);
    assert.equal((await call(`/admin/customers/${c.id}/days`, { token: boss, body: { planId: 'free', days: 10 } })).status, 400);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM admin_actions WHERE action = 'add_days'")).rows[0].n, 2);
  });

  await t.test('cancelled codes stop working, used codes are kept', async () => {
    const made = (await call('/admin/vouchers', { token: boss, body: { planId: 'pro', days: 7, count: 3, agent: 'Tunde' } })).body;
    assert.equal((await call('/vouchers/redeem', { token: buyer, body: { code: made.codes[0] } })).status, 200);
    assert.equal((await call(`/admin/vouchers/${made.batch}/cancel`, { token: boss, body: {} })).body.cancelled, 2);
    const refused = await call('/vouchers/redeem', { token: buyer, body: { code: made.codes[1] } });
    assert.match(refused.body.error, /cancelled/);
    assert.deepEqual((await call('/admin/agents', { token: boss })).body.agents, [{ agent: 'Tunde', total: 3, used: 1, cancelled: 2, unused: 0 }]);
  });

  await t.test('payments list', async () => {
    assert.deepEqual((await call('/admin/payments', { token: boss })).body.payments, []);
  });
});
