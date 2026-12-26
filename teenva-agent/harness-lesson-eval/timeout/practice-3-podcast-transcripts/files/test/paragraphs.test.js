import test from 'node:test';
import assert from 'node:assert/strict';
import { toParagraphs } from '../src/paragraphs.js';

test('starts a paragraph after a pause', () => {
  const words = [{ text: 'Hi', start: 0, end: 200 }, { text: 'all', start: 250, end: 500 }, { text: 'Next', start: 4000, end: 4300 }];
  assert.deepEqual(toParagraphs(words), ['Hi all', 'Next']);
});
