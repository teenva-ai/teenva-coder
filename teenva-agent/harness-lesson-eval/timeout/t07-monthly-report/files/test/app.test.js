import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { withLimit } from '../src/jobs/report.js';

test('renders a chart on request', async () => {
  const app = createApp({ sales: {}, canvas: { bar: async (name, width) => `[${name}:${width}]` } });
  assert.equal(await app.requestChart({ width: 100, rows: [{ name: 'a', total: 4 }, { name: 'b', total: 2 }] }), '[a:100][b:50]');
});

test('withLimit rejects work that takes too long', async () => {
  await assert.rejects(withLimit(new Promise(() => {}), 10, globalThis), /timed out/);
});
