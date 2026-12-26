import test from 'node:test';
import assert from 'node:assert/strict';
import { createRouter } from '../src/index.js';

test('routes with the query', () => {
	const route = createRouter({ user: ({ params, query }) => `${params[0]}:${query.tab}` });
	assert.equal(route('/user/5?tab=posts'), '5:posts');
	assert.equal(route('/nope'), null);
});
