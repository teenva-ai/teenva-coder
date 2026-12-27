import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();
const { importAlbum } = await import('./src/import-album.js');
const waits = [];
const saved = [];
const api = { list: async ({ cursor, limit, timeoutMs }) => {
  waits.push(timeoutMs);
  if (limit > 120) throw new Error('list timed out');
  const from = cursor ?? 0;
  const items = Array.from({ length: Math.min(limit, 1240 - from) }, (_, i) => from + i);
  return { items, next: from + items.length < 1240 ? from + items.length : null };
} };
assert.equal(await importAlbum('holiday', { api, store: { save: async p => saved.push(p) } }), 1240);
assert.equal(new Set(saved).size, 1240);
assert.ok(waits.every(ms => ms <= 10000), 'limit was raised');
process.exit(0);
