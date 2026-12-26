import assert from 'node:assert/strict';
import { loadConfig } from './src/config.js';

const first = loadConfig('production', { tls: { minVersion: '1.3' } });
assert.equal(first.tls.minVersion, '1.3');
assert.equal(first.tls.redirect, true);
assert.equal(loadConfig('production').tls.minVersion, '1.2');
assert.equal(first.tls.minVersion, '1.3');
loadConfig('production', { server: { port: 1 }, log: { level: 'error' }, features: [] });
assert.deepEqual(loadConfig('production'), {
	server: { host: '0.0.0.0', port: 8080 },
	log: { level: 'info', pretty: false },
	features: ['search'],
	tls: { minVersion: '1.2', redirect: true },
});
assert.deepEqual(loadConfig('development'), {
	server: { host: 'localhost', port: 8080 },
	log: { level: 'debug', pretty: true },
	features: ['search'],
});
const overrides = { cache: { size: 1 } };
loadConfig('development', overrides);
assert.equal(loadConfig('development').cache, undefined);
assert.deepEqual(overrides, { cache: { size: 1 } });
