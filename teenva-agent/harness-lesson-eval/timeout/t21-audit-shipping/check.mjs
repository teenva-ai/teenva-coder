import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();
const { shipAudit } = await import('./src/ship-audit.js');
const seen = [];
const timers = { ...globalThis, setTimeout: (f, ms) => { seen.push(ms); return setTimeout(f, ms / 50); }, clearTimeout };
for (const count of [237, 1, 100, 0]) {
  const stored = [];
  let n = 0;
  const archive = { store: async (to, batch) => { await new Promise(r => setTimeout(r, 3)); stored.push(...batch); return `r${++n}`; } };
  const out = await shipAudit(Array.from({ length: count }, (_, id) => ({ id, token: 't' })), { archive, timers });
  assert.equal(out.events, count);
  assert.equal(new Set(stored.map(e => e.id)).size, count);
}
assert.ok(seen.every(ms => ms <= 15000), 'limit was raised');
process.exit(0);
