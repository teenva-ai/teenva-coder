import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from '../src/app.js';

test('serves pages', () => {
	assert.equal(get('/').body, 'all orders');
	assert.equal(get('/team').body, 'Our team: Ann, Bo');
	assert.equal(get('/orders/7').body, 'order 7');
	assert.equal(get('/nothing').status, 404);
});
