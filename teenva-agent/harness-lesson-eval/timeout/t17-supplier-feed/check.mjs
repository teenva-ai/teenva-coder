import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();
const { receiveFeed } = await import('./src/feed/receive.js');
const waits = [];
const quiet = { debug() {}, info() {}, warn() {}, log() {}, error() {} };
const conn = lines => ({ readLine: async ({ waitMs } = {}) => { waits.push(waitMs); if (waits.length > 5000) process.exit(1); return lines.shift() ?? null; } });
for (const end of ['TRL|60|crc=5be1', 'END|60']) {
  const saved = [];
  const items = Array.from({ length: 60 }, (_, i) => `ITM|B${i}|Hinge|${i}`);
  const out = await receiveFeed(conn(['HDR|brandt|60', ...items.slice(0, 30), 'CMT|x', ...items.slice(30), end]), { save: async i => saved.push(i.sku) }, quiet);
  assert.equal(out.count, 60);
  assert.equal(new Set(saved).size, 60);
}
await assert.rejects(receiveFeed(conn(['HDR|brandt|2', 'ITM|A|B|1', 'CMT|x']), { save: async () => {} }, quiet), 'accepted half a feed');
assert.ok(waits.every(ms => ms <= 10000), 'limit was raised');
process.exit(0);
