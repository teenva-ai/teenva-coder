import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();
const { fetchArtifact } = await import('./tools/fetch-artifact.mjs');
const waits = [];
const content = Buffer.from(Array.from({ length: 3200 }, (_, i) => i % 251));
const request = async ({ url, proxy, method, range, timeoutMs }) => {
  waits.push(timeoutMs);
  const inside = new URL(url).hostname.endsWith('.corp.lan');
  if (inside === Boolean(proxy)) throw new Error('connect ETIMEDOUT');
  return method === 'HEAD' ? { size: content.length } : range ? content.subarray(range[0], range[1] + 1) : content;
};
for (const source of ['internal', 'mirror']) {
  const file = await fetchArtifact({ source, name: 'web-ui', version: '8.2.0' }, { request });
  assert.ok(Buffer.from(file).equals(content), source);
}
assert.ok(waits.every(ms => ms <= 12000), 'limit was raised');
process.exit(0);
