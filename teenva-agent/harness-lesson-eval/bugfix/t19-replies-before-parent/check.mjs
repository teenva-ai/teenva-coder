import assert from 'node:assert/strict';
import { buildThread } from './src/thread.js';
import { renderThread } from './src/render.js';

const show = pairs => renderThread(buildThread(pairs.map(([id, parentId]) => ({ id, parentId: parentId ?? null }))));
assert.deepEqual(show([['k', 'm'], ['m', 'a'], ['a']]), ['a (2 replies)', '  m (1 reply)', '    k']);
assert.deepEqual(show([['a'], ['m', 'a'], ['k', 'm']]), ['a (2 replies)', '  m (1 reply)', '    k']);
assert.deepEqual(show([['m', 'a'], ['a'], ['k', 'm']]), ['a (2 replies)', '  m (1 reply)', '    k']);
assert.deepEqual(show([['z', 'y'], ['y', 'x'], ['x', 'w'], ['w'], ['v', 'w']]), ['w (4 replies)', '  x (2 replies)', '    y (1 reply)', '      z', '  v']);
assert.deepEqual(show([['y', 'x'], ['x', 'gone']]), ['x (1 reply)', '  y']);
