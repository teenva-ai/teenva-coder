import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config/load.js';

test('merges the stage over the defaults', () => {
	assert.equal(loadConfig('production').maxRetries, 5);
	assert.equal(loadConfig('staging').maxRetries, 2);
});

test('reads the environment', () => {
	assert.equal(loadConfig('staging', { APP_BATCH_SIZE: '25' }).batchSize, 25);
});
