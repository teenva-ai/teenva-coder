import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();
const { bookCrossing } = await import('./src/book-crossing.js');
const waits = [];
let n = 0;
const broker = { request: async ({ queue, timeoutMs }) => {
  waits.push(timeoutMs);
  if (queue !== 'bookings.v2') throw new Error('no reply');
  return { seat: ++n };
} };
assert.deepEqual(await bookCrossing('F1', ['Ana', 'Bo'], { broker }), [{ passenger: 'Ana', seat: 1 }, { passenger: 'Bo', seat: 2 }]);
assert.ok(waits.every(ms => ms <= 5000), 'limit was raised');
process.exit(0);
