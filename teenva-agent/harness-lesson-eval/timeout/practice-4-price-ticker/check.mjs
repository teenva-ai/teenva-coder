import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();
const { readTicker } = await import('./src/ticker.js');
const up = ['quotes-a.internal:7001', 'quotes-b.internal:7011'];
const waits = [];
const lines = await readTicker({ connect: async ({ host, port, timeoutMs }) => {
  waits.push(timeoutMs);
  return up.includes(`${host}:${port}`) ? { snapshot: async () => [{ symbol: host[7], price: 1, previous: 1 }] } : null;
} });
assert.equal(lines.length, 2);
assert.ok(lines.some(l => l.startsWith('energy:')));
assert.ok(waits.every(ms => ms <= 2000), 'limit was raised');
process.exit(0);
