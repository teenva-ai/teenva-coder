import test from 'node:test';
import assert from 'node:assert/strict';
import { topTags } from '../src/tags.js';
import { tagCloud } from '../src/cloud.js';
import { relatedTags } from '../src/related.js';

const blog = [{ tags: ['js', 'css'] }, { tags: ['JS ', 'js', 'html'] }];
const docs = [{ tags: ['css', 'api'] }, { tags: ['js'] }];

test('tags of one site', () => {
	assert.deepEqual(topTags([blog]), [['js', 2], ['css', 1], ['html', 1]]);
});

test('tags of two sites', () => {
	assert.deepEqual(topTags([blog, docs], 2), [['js', 3], ['css', 2]]);
});

test('related tags', () => {
	assert.deepEqual(relatedTags(docs, 'api'), ['css']);
});

test('no sites', () => {
	assert.deepEqual(topTags([]), []);
});

test('a tag cloud', () => {
	assert.deepEqual(tagCloud([blog, docs]), [
		{ tag: 'api', size: 2 },
		{ tag: 'css', size: 3 },
		{ tag: 'html', size: 2 },
		{ tag: 'js', size: 5 },
	]);
});
