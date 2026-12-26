import test from 'node:test';
import assert from 'node:assert/strict';
import { Editor } from '../src/editor.js';
import { play } from '../src/macro.js';

test('typing in the middle', () => {
	assert.equal(play(new Editor(), [['type', 'ac'], ['moveTo', 1], ['type', 'b']]), 'abc');
});

test('undo a backspace', () => {
	assert.equal(play(new Editor(), [['type', 'hello'], ['backspace', 2], ['undo']]), 'hello');
});

test('undo and redo several steps', () => {
	const editor = new Editor();
	play(editor, [['type', 'a'], ['type', 'b'], ['type', 'c'], ['undo'], ['undo'], ['undo']]);
	assert.equal(editor.text, '');
	assert.equal(play(editor, [['redo'], ['redo'], ['redo']]), 'abc');
	assert.equal(play(editor, [['undo'], ['undo']]), 'a');
});

test('undo and redo on an empty editor', () => {
	assert.equal(play(new Editor(), [['undo'], ['redo']]), '');
});
