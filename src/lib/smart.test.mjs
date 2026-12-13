// Run: npm run test:app
import test from 'node:test';
import assert from 'node:assert';
import { rankServers, connectOrder } from './smart.ts';

const s = (id, extra = {}) => ({ id, status: 'AVAILABLE', vip: false, tier: 'free', loadPct: 20, ...extra });

test('ranking skips offline, full, maintenance and locked servers', () => {
  const list = [s('a', { status: 'OFFLINE' }), s('b', { status: 'FULL' }), s('c', { status: 'MAINTENANCE' }), s('d', { vip: true, tier: 'vip' }), s('e', { loadPct: 80 }), s('f')];
  assert.deepEqual(rankServers(list, false).map((x) => x.id), ['f', 'e']);
  assert.deepEqual(rankServers(list, true).map((x) => x.id), ['d', 'f', 'e']);
});

test('measured latency counts alongside load', () => {
  const list = [s('near', { loadPct: 40 }), s('far', { loadPct: 20 })];
  assert.equal(rankServers(list, false, { near: 40, far: 400 })[0].id, 'near');
  assert.equal(rankServers(list, false)[0].id, 'far');
});

test('connect order keeps the chosen server unless it is down', () => {
  const list = [s('a', { loadPct: 90 }), s('b'), s('c', { loadPct: 30 }), s('d', { status: 'OFFLINE' })];
  assert.deepEqual(connectOrder(list, 'a', false), ['a', 'b', 'c']);
  assert.deepEqual(connectOrder(list, 'd', false), ['b', 'c', 'a']);
  assert.deepEqual(connectOrder([s('d', { status: 'OFFLINE' })], 'd', false), ['d']);
});
