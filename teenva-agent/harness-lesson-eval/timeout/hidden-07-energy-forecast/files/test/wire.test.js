import test from 'node:test';
import assert from 'node:assert/strict';
import { decode, encode } from '../src/wire.js';

test('keeps the fields of a message', () => {
  assert.deepEqual(decode(encode({ site: 'a', hours: 2 })), { site: 'a', hours: 2 });
});
