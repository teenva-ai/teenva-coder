import test from 'node:test';
import assert from 'node:assert/strict';
import { buildThread } from '../src/thread.js';
import { renderThread } from '../src/render.js';
import { mostDiscussed } from '../src/popular.js';

const comments = [
	{ id: 'a', parentId: null },
	{ id: 'b', parentId: 'a' },
	{ id: 'c', parentId: null },
	{ id: 'd', parentId: 'c' },
	{ id: 'e', parentId: 'd' },
	{ id: 'f', parentId: 'd' },
];

test('a thread as text', () => {
	assert.deepEqual(renderThread(buildThread(comments)), [
		'a (1 reply)',
		'  b',
		'c (3 replies)',
		'  d (2 replies)',
		'    e',
		'    f',
	]);
});

test('the most discussed comments', () => {
	assert.deepEqual(mostDiscussed(buildThread(comments), 1), ['c']);
});

test('a reply to a removed comment', () => {
	assert.deepEqual(renderThread(buildThread([{ id: 'x', parentId: 'gone' }, { id: 'y', parentId: 'x' }])), ['x (1 reply)', '  y']);
});

test('an empty discussion', () => {
	assert.deepEqual(buildThread([]), []);
});
