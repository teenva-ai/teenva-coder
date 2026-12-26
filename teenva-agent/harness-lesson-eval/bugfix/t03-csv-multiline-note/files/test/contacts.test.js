import test from 'node:test';
import assert from 'node:assert/strict';
import { importContacts } from '../src/importer.js';
import { exportContacts } from '../src/exporter.js';
import { dedupe } from '../src/dedupe.js';

test('plain rows', () => {
	assert.deepEqual(importContacts('Name,Note\r\nAnn,friend\r\n\r\nBob,\r\n'), [
		{ name: 'Ann', note: 'friend' },
		{ name: 'Bob', note: '' },
	]);
});

test('a quoted comma', () => {
	assert.deepEqual(importContacts('name,note\n"Jones, Ann",x'), [{ name: 'Jones, Ann', note: 'x' }]);
});

test('an export can be read back', () => {
	const contacts = [
		{ name: 'Ann', note: 'first\nsecond' },
		{ name: 'Bob', note: 'says "hi", often' },
	];
	assert.deepEqual(importContacts(exportContacts(contacts, ['name', 'note'])), contacts);
});

test('dedupe keeps the first', () => {
	assert.deepEqual(dedupe([{ name: 'Ann', note: '1' }, { name: 'ann', note: '2' }]), [{ name: 'Ann', note: '1' }]);
});
