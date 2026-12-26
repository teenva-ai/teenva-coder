import assert from 'node:assert/strict';
import { topTags } from './src/tags.js';
import { tagCloud } from './src/cloud.js';

const site = (...tags) => tags.map(tag => ({ tags: [tag] }));
assert.deepEqual(topTags([[{ tags: ['js', 'constructor'] }], [{ tags: ['constructor'] }]], 1), [['constructor', 2]]);
assert.deepEqual(topTags([site('valueOf', 'constructor'), site('constructor')]), [['constructor', 2], ['valueof', 1]]);
assert.deepEqual(topTags([site('constructor', 'js', 'js')]), [['js', 2], ['constructor', 1]]);
assert.deepEqual(topTags([site('js'), site('js', 'css')]), [['js', 2], ['css', 1]]);
assert.deepEqual(tagCloud([site('constructor')]), [{ tag: 'constructor', size: 5 }]);
