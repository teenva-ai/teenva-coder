import test from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../src/cli/run.js';

test('runs a command', () => {
	assert.deepEqual(run({ users: ['b', 'a'] }, ['list-users']), { code: 0, output: 'a, b' });
	assert.equal(run({}, ['nope']).code, 2);
});
