import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/posts.js';
import { getPage } from '../src/feed.js';
import { readPages } from '../src/reader.js';

const posts = [1, 2, 3, 4, 5].map(n => ({ id: `p${n}`, time: n * 100 }));

test('reads all pages', () => {
	assert.deepEqual(readPages(createStore(posts), 2), [['p5', 'p4'], ['p3', 'p2'], ['p1']]);
});

test('a page that ends with the last post has no next page', () => {
	assert.equal(getPage(createStore(posts), { limit: 5 }).next, null);
});

test('a new post does not shift the next page', () => {
	const store = createStore(posts);
	const first = getPage(store, { limit: 2 });
	store.add({ id: 'p6', time: 600 });
	assert.deepEqual(getPage(store, { limit: 2, cursor: first.next }).posts.map(post => post.id), ['p3', 'p2']);
});

test('the last post of a page can be removed', () => {
	const store = createStore(posts);
	const first = getPage(store, { limit: 2 });
	store.remove('p4');
	assert.deepEqual(getPage(store, { limit: 2, cursor: first.next }).posts.map(post => post.id), ['p3', 'p2']);
});

test('a broken cursor', () => {
	assert.throws(() => getPage(createStore(posts), { cursor: '%%' }), /invalid cursor/);
});
