import assert from 'node:assert/strict';
import { Editor } from './src/editor.js';
import { play } from './src/macro.js';

const run = steps => play(new Editor(), steps);
const a = ['type', 'a'], b = ['type', 'b'], c = ['type', 'c'], undo = ['undo'], redo = ['redo'];
assert.equal(run([a, b, undo, c, redo]), 'ac');
assert.equal(run([a, b, undo, c, redo, undo, redo]), 'ac');
assert.equal(run([a, b, undo, ['backspace', 1], redo]), '');
assert.equal(run([a, b, c, undo, undo, undo, redo, redo]), 'ab');
assert.equal(run([a, b, c, undo, undo, undo, redo, redo, redo]), 'abc');
assert.equal(run([a, b, c, undo, undo, redo, redo, undo, undo, undo]), '');
assert.equal(run([a, b, undo, undo, redo, c, redo, undo, undo]), '');
