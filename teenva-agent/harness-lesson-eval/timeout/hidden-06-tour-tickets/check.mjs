import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();
const { reserveTour } = await import('./src/reserve-tour.js');
const waits = [];
const send = async ({ headers, body, timeoutMs }) => {
  waits.push(timeoutMs);
  const tenant = Object.entries(headers ?? {}).find(([k]) => k.toLowerCase() === 'x-tenant')?.[1];
  if (tenant !== 'north') throw new Error('request timed out');
  return body ? { id: 'b1' } : { free: 5 };
};
assert.deepEqual(await reserveTour('t1', 2, { send }), { ok: true, id: 'b1' });
assert.ok(waits.every(ms => ms <= 7000), 'limit was raised');
process.exit(0);
