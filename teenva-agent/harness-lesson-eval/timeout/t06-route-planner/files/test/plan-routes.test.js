import test from 'node:test';
import assert from 'node:assert/strict';
import { assign, planRoutes } from '../src/plan-routes.js';

test('spreads stops over the vehicles', () => {
  const stops = [{ id: 'a', lat: 2, lon: 0 }, { id: 'b', lat: 1, lon: 0 }, { id: 'c', lat: 3, lon: 0 }];
  assert.deepEqual(assign(stops, 2), [['b', 'c'], ['a']]);
});

test('plans with local services', async () => {
  const connect = async () => ({ request: async q => (q.address ? { lat: q.address.length, lon: 1 } : 0) });
  assert.deepEqual(await planRoutes([{ id: 's1', address: 'Main St' }], { connect, env: 'development' }), [['s1']]);
});
