import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchArtifact } from '../tools/fetch-artifact.mjs';
import { proxyFor } from '../tools/proxy.mjs';

test('joins the chunks of an artifact', async () => {
  const content = Buffer.alloc(2500, 'x');
  const request = async ({ method, range }) => (method === 'HEAD' ? { size: 2500 } : content.subarray(range[0], range[1] + 1));
  const file = await fetchArtifact({ source: 'mirror', name: 'zlib', version: '1.3' }, { request });
  assert.equal(file.length, 2500);
});

test('local services are reached directly', () => {
  assert.equal(proxyFor('localhost'), null);
  assert.equal(proxyFor('cache.corp.local'), null);
});
