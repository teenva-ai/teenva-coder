import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();
const { createApp } = await import('./src/app.js');
const seen = [];
const timers = { ...globalThis, setTimeout: (f, ms) => { seen.push(ms); return setTimeout(f, ms / 50); }, clearTimeout };
const app = createApp({
  timers,
  sales: { byCustomer: async () => [{ name: 'a', total: 4 }, { name: 'b', total: 2 }] },
  canvas: { bar: async name => `[${name}]` },
});
const months = Array.from({ length: 10 }, (_, i) => `2026-${i}`);
const reports = await Promise.all(months.map(m => app.requestReport(m)));
assert.deepEqual(reports.map(r => r.month), months);
assert.ok(reports.every(r => r.chart === '[a][b]'));
assert.ok(seen.every(ms => ms <= 20000), 'limit was raised');
process.exit(0);
