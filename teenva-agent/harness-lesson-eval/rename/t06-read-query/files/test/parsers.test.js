import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHash, parsePath, parseQuery } from '../src/url/parsers.js';

test('splits a url', () => {
	assert.deepEqual(parsePath('/a/b?x=1'), ['a', 'b']);
	assert.deepEqual(parseQuery('/a?x=1#top'), { x: '1' });
	assert.equal(parseHash('/a#top'), 'top');
});
