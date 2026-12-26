import test from 'node:test';
import assert from 'node:assert/strict';
import { createTranslateApi } from '../src/translate-api.js';
import { applyGlossary } from '../src/glossary.js';

test('refuses to continue when the text is not accepted', async () => {
  const api = createTranslateApi({ post: async () => ({ status: 422 }) }, 'http://x');
  await assert.rejects(api.submit('hi', 'sv'), /refused: 422/);
});

test('a throttled lookup counts as pending', async () => {
  const api = createTranslateApi({ get: async () => ({ status: 429 }) }, 'http://x');
  assert.deepEqual(await api.lookup('1'), { status: 'pending' });
});

test('glossary terms are replaced', () => {
  assert.equal(applyGlossary('red Bolt', { Bolt: 'bult' }), 'red bult');
});
