import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();
const { planRoutes } = await import('./src/plan-routes.js');
const up = new Set(['geocoder.internal:8085', 'traffic.internal:8090']);
const waits = [];
const connect = async ({ host, port, timeoutMs }) => {
  waits.push(timeoutMs);
  if (!up.has(`${host}:${port}`)) throw new Error('connect ETIMEDOUT');
  return { request: async q => (q.address ? { lat: Number(q.address), lon: 1 } : 5) };
};
const routes = await planRoutes([{ id: 's1', address: '1' }, { id: 's2', address: '2' }], { connect, env: 'production' });
assert.deepEqual(routes.flat().sort(), ['s1', 's2']);
assert.ok(waits.every(ms => ms <= 3000), 'limit was raised');
process.exit(0);
