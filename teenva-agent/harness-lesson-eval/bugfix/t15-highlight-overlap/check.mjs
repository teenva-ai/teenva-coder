import assert from 'node:assert/strict';
import { highlight } from './src/highlight.js';
import { search } from './src/search.js';

const m = text => `<mark>${text}</mark>`;
assert.equal(highlight('JavaScript and Java', ['and', 'javascript', 'java']), `${m('JavaScript')} ${m('and')} ${m('Java')}`);
assert.equal(highlight('JavaScript and Java', ['java', 'javascript', 'and']), `${m('JavaScript')} ${m('and')} ${m('Java')}`);
assert.equal(highlight('one two three', ['three', 'one']), `${m('one')} two ${m('three')}`);
assert.equal(highlight('database', ['tabase', 'data']), m('database'));
assert.equal(highlight('abcdef', ['abcdef', 'bc', 'e']), m('abcdef'));
assert.equal(highlight('banana <b>', ['ana']), `b${m('anana')} &lt;b&gt;`);
assert.deepEqual(search(['Python in depth'], 'depth python'), [`${m('Python')} in ${m('depth')}`]);
