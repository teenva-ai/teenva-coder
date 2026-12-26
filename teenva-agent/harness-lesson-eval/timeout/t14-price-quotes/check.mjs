import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();
const { createQuotes } = await import('./services/quotes.js');
const seen = [];
const timers = { setTimeout: (f, ms) => { seen.push(ms); return setTimeout(f, ms / 20); }, clearTimeout };
let handler;
const bus = {
  subscribe: (topic, h) => { handler = h; },
  publish: async (topic, m) => {
    setTimeout(() => handler({ correlation: m.correlation.toUpperCase(), body: { total: `${m.body.quantity}.50` } }), m.body.quantity === 1 ? 60 : 25);
  },
};
const quotes = createQuotes(bus, { timers });
const [a, b] = await Promise.all([quotes.quote('K-1', 1), quotes.quote('K-2', 2)]);
assert.equal(a.cents, 150);
assert.equal(b.cents, 250);
assert.ok(seen.every(ms => ms <= 8000), 'limit was raised');
process.exit(0);
