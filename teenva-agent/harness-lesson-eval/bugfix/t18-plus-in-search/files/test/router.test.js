import test from 'node:test';
import assert from 'node:assert/strict';
import { buildQuery, parseQuery } from '../src/query.js';
import { matchRoute } from '../src/router.js';
import { routes } from '../src/routes.js';

test('a path with a parameter', () => {
	assert.deepEqual(matchRoute(routes, '/users/ann/posts?page=2'), { name: 'user', params: { name: 'ann' }, query: { page: '2' } });
	assert.equal(matchRoute(routes, '/nowhere'), undefined);
});

test('special characters in a path', () => {
	assert.equal(matchRoute(routes, '/users/J%C3%BCrgen%20K/posts').params.name, 'Jürgen K');
});

test('a plus is a space in a query', () => {
	assert.deepEqual(matchRoute(routes, '/search?q=red+shoes#top').query, { q: 'red shoes' });
});

test('a list in a query', () => {
	assert.deepEqual(parseQuery('tag=a&tag=b&x='), { tag: ['a', 'b'], x: '' });
});

test('a search can be linked', () => {
	const query = { q: 'c++ lang', tag: ['a&b', '50%'] };
	assert.deepEqual(matchRoute(routes, `/search?${buildQuery(query)}`).query, query);
});
