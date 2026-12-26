import test from 'node:test';
import assert from 'node:assert/strict';
import { highlight } from '../src/highlight.js';
import { search } from '../src/search.js';

test('one term', () => {
	assert.equal(highlight('Go is not Django', ['go']), '<mark>Go</mark> is not Djan<mark>go</mark>');
});

test('no terms', () => {
	assert.equal(highlight('a < b', []), 'a &lt; b');
});

test('a term next to special characters', () => {
	assert.equal(highlight('C & <Rust>', ['rust']), 'C &amp; &lt;<mark>Rust</mark>&gt;');
});

test('terms that touch', () => {
	assert.equal(highlight('database', ['data', 'base']), '<mark>database</mark>');
});

test('a term that overlaps itself', () => {
	assert.equal(highlight('banana', ['ana']), 'b<mark>anana</mark>');
});

test('searching titles', () => {
	assert.deepEqual(search(['Learn Python', 'Python in depth', 'Rust'], 'python depth'), ['<mark>Python</mark> in <mark>depth</mark>']);
});
