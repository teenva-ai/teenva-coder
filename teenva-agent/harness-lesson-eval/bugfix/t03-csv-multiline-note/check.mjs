import assert from 'node:assert/strict';
import { importContacts } from './src/importer.js';
import { exportContacts } from './src/exporter.js';

assert.deepEqual(importContacts('name,note\n"Ann ""AJ"" Jones","line one\nline two"'), [{ name: 'Ann "AJ" Jones', note: 'line one\nline two' }]);
assert.deepEqual(importContacts('name,note\r\nAnn,friend\r\n\r\nBob,\r\n'), [{ name: 'Ann', note: 'friend' }, { name: 'Bob', note: '' }]);
assert.deepEqual(importContacts('name,note\n"Jones, Ann",""\nBob,x\n'), [{ name: 'Jones, Ann', note: '' }, { name: 'Bob', note: 'x' }]);
const contacts = [
	{ name: 'Ann', note: 'first\nsecond, "third"\nfourth' },
	{ name: '"Q"', note: '"' },
	{ name: 'Bob', note: 'says "hi", often' },
	{ name: 'Cy', note: '' },
];
assert.deepEqual(importContacts(exportContacts(contacts, ['name', 'note'])), contacts);
