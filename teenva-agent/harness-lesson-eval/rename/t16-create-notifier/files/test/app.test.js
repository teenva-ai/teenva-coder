import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

test('runs actions', () => {
	const app = createApp();
	assert.equal(app.run('invite', 'cy'), 'cy');
	assert.equal(app.run('reset', 'nobody'), false);
	assert.equal(app.run('reset', 'ann'), true);
});
