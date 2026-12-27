import test from 'node:test';
import assert from 'node:assert/strict';
import { bookCrossing } from '../src/book-crossing.js';

test('returns a seat for each passenger in order', async () => {
  let n = 0;
  const broker = { request: async () => ({ seat: ++n }) };
  assert.deepEqual(await bookCrossing('F1', ['Ana', 'Bo'], { broker }), [{ passenger: 'Ana', seat: 1 }, { passenger: 'Bo', seat: 2 }]);
});
