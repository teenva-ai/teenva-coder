import test from 'node:test';
import assert from 'node:assert/strict';
import { importAlbum } from '../src/import-album.js';

test('follows the cursor to the end', async () => {
  const saved = [];
  const api = { list: async ({ cursor }) => ({ items: [cursor], next: cursor < 2 ? cursor + 1 : null }) };
  assert.equal(await importAlbum('a', { api, store: { save: async p => saved.push(p) } }), 3);
  assert.deepEqual(saved, [0, 1, 2]);
});
