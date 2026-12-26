import test from 'node:test';
import assert from 'node:assert/strict';
import { renderNext, RenderTimeout } from '../src/render-worker.js';

const assets = { font: async family => ({ family }) };
const pdf = { render: async invoice => `${invoice.id}.pdf` };

test('renders and acknowledges the next invoice', async () => {
  const acked = [];
  const channel = {
    prefetch: async () => {},
    get: async () => ({ tag: 1, body: '{"id":"inv-1"}' }),
    ack: async message => acked.push(message.tag),
  };
  assert.deepEqual(await renderNext({ channel, assets, pdf }), { invoice: 'inv-1', file: 'inv-1.pdf' });
  assert.deepEqual(acked, [1]);
});

test('reports a timeout when nothing arrives', async () => {
  const channel = { prefetch: async () => {}, get: async () => null, ack: async () => {} };
  await assert.rejects(renderNext({ channel, assets, pdf }), RenderTimeout);
});
