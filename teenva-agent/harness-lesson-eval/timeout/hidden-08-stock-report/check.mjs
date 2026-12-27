import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();
const { stockReport } = await import('./src/stock-report.js');
const waits = [];
let open = 0;
const openSession = async ({ warehouse, timeoutMs }) => {
  waits.push(timeoutMs);
  if (open >= 4) throw new Error(`session ${warehouse} timed out`);
  open++;
  await new Promise(r => setTimeout(r, 5));
  return { query: async () => [{ quantity: 2 }, { quantity: warehouse.length }], close: async () => { open--; } };
};
assert.deepEqual(await stockReport('K1', { openSession }), { bern: 6, graz: 6, lyon: 6, oslo: 6, porto: 7, turin: 7 });
assert.equal(open, 0);
assert.ok(waits.every(ms => ms <= 5000), 'limit was raised');
process.exit(0);
