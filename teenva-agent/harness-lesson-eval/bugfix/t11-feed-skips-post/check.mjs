import assert from 'node:assert/strict';
import { createStore } from './src/posts.js';
import { getPage } from './src/feed.js';
import { readPages } from './src/reader.js';

const make = times => times.map((time, i) => ({ id: `p${i + 1}`, time }));
const ids = page => page.posts.map(post => post.id);
function verify(times, limit) {
	const pages = readPages(createStore(make(times)), limit);
	assert.equal(pages.length, Math.ceil(times.length / limit), JSON.stringify(pages));
	const all = pages.flat();
	assert.deepEqual([...all].sort(), make(times).map(post => post.id).sort());
	const seen = all.map(id => times[Number(id.slice(1)) - 1]);
	assert.deepEqual(seen, [...times].sort((a, b) => b - a));
}
verify([100, 200, 200, 300], 2);
verify([100, 200, 200, 200, 200, 300], 2);
verify([200, 200, 200, 200, 200], 1);
verify([100, 200, 300, 400, 500], 2);
const store = createStore(make([100, 200, 300, 400, 500]));
const first = getPage(store, { limit: 2 });
store.add({ id: 'p6', time: 600 });
store.remove('p4');
assert.deepEqual(ids(getPage(store, { limit: 2, cursor: first.next })), ['p3', 'p2']);
