import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();
const { publishCatalog } = await import('./src/publish.js');
let t = 0;
const keys = new Map();
const store = {
  setIfAbsent: async (k, v, ttl) => { if (keys.has(k) && keys.get(k) > t) return false; keys.set(k, t + ttl); return true; },
  remove: async k => (keys.delete(k) ? 1 : 0),
};
const clock = { now: () => t, sleep: async ms => { t += ms; } };
let busy = 0;
const cdn = { upload: async () => { assert.ok([...keys.values()].some(until => until > t), 'published without a lock'); busy++; }, purge: async () => {} };
for (const region of ['EU-North', 'EU-North', ' eu-west ', ' eu-west ', 'us-east', 'us-east']) {
  await publishCatalog({ region, items: [{ sku: 'a' }] }, { store, cdn, clock });
  assert.equal(keys.size, 0, 'a lock was left behind');
}
assert.equal(busy, 6);
assert.ok(t < 1000);
const block = { ...store, setIfAbsent: async () => false };
await assert.rejects(publishCatalog({ region: 'us-east', items: [] }, { store: block, cdn, clock }));
assert.ok(t <= 22000, 'wait was raised');
process.exit(0);
