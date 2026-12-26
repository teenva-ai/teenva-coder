import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { describe } from '../src/describe.js';

test('the development preset', () => {
	assert.deepEqual(describe(loadConfig('development')), [
		'features=search',
		'log.level=debug',
		'log.pretty=true',
		'server.host=localhost',
		'server.port=8080',
	]);
});

test('overrides win', () => {
	const config = loadConfig('production', { server: { port: 443 }, features: ['search', 'export'] });
	assert.equal(config.server.host, '0.0.0.0');
	assert.equal(config.server.port, 443);
	assert.deepEqual(config.features, ['search', 'export']);
	assert.deepEqual(config.tls, { minVersion: '1.2', redirect: true });
});

test('an unknown environment', () => {
	assert.throws(() => loadConfig('moon'), /unknown environment/);
});
