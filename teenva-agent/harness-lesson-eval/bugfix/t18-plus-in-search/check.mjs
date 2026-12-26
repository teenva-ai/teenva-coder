import assert from 'node:assert/strict';
import { buildQuery, parseQuery } from './src/query.js';
import { matchRoute } from './src/router.js';
import { routes } from './src/routes.js';

const query = url => matchRoute(routes, url).query;
assert.deepEqual(query('/search?q=c%2B%2B+lang'), { q: 'c++ lang' });
assert.deepEqual(query('/search?q=red+shoes#top'), { q: 'red shoes' });
assert.deepEqual(query('/search?q=a%26b%3Dc&n=1'), { q: 'a&b=c', n: '1' });
assert.deepEqual(query('/search?q=50%25'), { q: '50%' });
assert.deepEqual(parseQuery('q=1%2B1+x'), { q: '1+1 x' });
assert.equal(matchRoute(routes, '/users/J%C3%BCrgen%20K/posts?x=1').params.name, 'Jürgen K');
assert.equal(matchRoute(routes, '/tags/c++').params.tag, 'c++');
assert.equal(matchRoute(routes, '/tags/c%2B%2B').params.tag, 'c++');
const data = { q: 'c++ & 100% "x"', tag: ['a+b', 'c d'] };
assert.deepEqual(query(`/search?${buildQuery(data)}`), data);
