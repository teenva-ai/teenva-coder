import test from 'node:test';
import assert from 'node:assert/strict';
import { slugify, slugifyPath } from '../packages/text/src/index.js';

test('makes slugs', () => {
	assert.equal(slugify(' Hello World! '), 'hello-world');
	assert.equal(slugifyPath('My Blog/New Post'), 'my-blog/new-post');
});
