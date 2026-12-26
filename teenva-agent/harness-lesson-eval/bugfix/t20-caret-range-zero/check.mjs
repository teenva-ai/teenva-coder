import assert from 'node:assert/strict';
import { satisfies } from './src/range.js';
import { resolve } from './src/resolve.js';

assert.equal(resolve('^0.2.3', ['0.2.9', '0.2.10', '0.3.0']), '0.2.10');
assert.equal(resolve('^0.2.3', ['0.3.0', '0.2.2']), undefined);
assert.equal(resolve('^1.2.0', ['1.10.0', '1.9.0', '2.0.0']), '1.10.0');
assert.equal(resolve('*', ['9.0.0', '10.0.0']), '10.0.0');
assert.equal(satisfies('0.0.4', '^0.0.3'), false);
assert.equal(satisfies('0.0.3', '^0.0.3'), true);
assert.equal(satisfies('0.0.4', '~0.0.3'), true);
assert.equal(satisfies('0.3.0', '~0.2.3'), false);
assert.equal(satisfies('1.9.0', '^1.2.3'), true);
