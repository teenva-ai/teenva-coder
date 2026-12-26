import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();
const { reindex } = await import('./src/reindex.js');
async function run(late) {
  let t = 0, steps = 0;
  const clock = { now: () => t, sleep: async ms => { t += ms; if (++steps > 5000) process.exit(1); } };
  const cluster = {
    bulk: async () => { t += 180; }, refresh: async () => 'r1',
    confirmations: async () => (t >= late ? [0, 1, 2, 3, 4, 5] : [0, 1, 2, 4, 5]),
  };
  try { await reindex([{ id: 1 }], { cluster, clock }); return { ok: true, t }; } catch { return { ok: false, t }; }
}
const good = await run(9000);
assert.ok(good.ok && good.t >= 9000 && good.t <= 48000, JSON.stringify(good));
const bad = await run(Infinity);
assert.ok(!bad.ok && bad.t <= 50000, `finished without all shards or limit raised: ${JSON.stringify(bad)}`);
process.exit(0);
