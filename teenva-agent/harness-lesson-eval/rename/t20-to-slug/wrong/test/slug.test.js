import test from 'node:test';
import assert from 'node:assert/strict';
import { toSlug, slugifyPath } from '../packages/text/src/index.js';

test('makes slugs', () => {
	assert.equal(toSlug(' Hello World! '), 'hello-world');
	assert.equal(slugifyPath('My Blog/New Post'), 'my-blog/new-post');
});
