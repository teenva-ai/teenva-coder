import test from 'node:test';
import assert from 'node:assert/strict';
import { satisfies } from '../src/range.js';
import { resolve } from '../src/resolve.js';
import { createLock } from '../src/lockfile.js';

test('exact, tilde and star', () => {
	assert.equal(satisfies('1.2.3', '1.2.3'), true);
	assert.equal(satisfies('1.2.4', '1.2.3'), false);
	assert.equal(satisfies('1.2.10', '~1.2.3'), true);
	assert.equal(satisfies('1.3.0', '~1.2.3'), false);
	assert.equal(satisfies('9.0.0', '*'), true);
});

test('caret', () => {
	assert.equal(satisfies('1.9.0', '^1.2.3'), true);
	assert.equal(satisfies('1.2.2', '^1.2.3'), false);
	assert.equal(satisfies('2.0.0', '^1.2.3'), false);
});

test('the newest version wins', () => {
	assert.equal(resolve('^1.0.0', ['1.0.0', '1.4.0', '1.3.9', '2.0.0']), '1.4.0');
	assert.equal(resolve('^3.0.0', ['1.0.0']), undefined);
});

test('caret below 1.0.0', () => {
	assert.equal(resolve('^0.2.3', ['0.2.9', '0.2.10', '0.3.0']), '0.2.10');
});

test('a lock', () => {
	assert.deepEqual(createLock({ a: '~1.0.0', b: '*' }, { a: ['1.0.0', '1.0.1'], b: ['2.0.0'] }), { a: '1.0.1', b: '2.0.0' });
	assert.throws(() => createLock({ c: '*' }, {}), /no version of c/);
});
