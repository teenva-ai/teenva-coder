import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();
const { taxRates } = await import('./lib/tax-rates.js');
const waits = [];
const connect = async ({ host, family, timeoutMs }) => {
  waits.push(timeoutMs);
  if (family !== 4 && host !== '198.51.100.12') throw new Error('connect timed out');
  return { get: async path => path.length, close: async () => {} };
};
assert.deepEqual(await taxRates(['de', 'fra'], { connect }), { de: 9, fra: 10 });
assert.ok(waits.every(ms => ms <= 4000), 'limit was raised');
process.exit(0);
