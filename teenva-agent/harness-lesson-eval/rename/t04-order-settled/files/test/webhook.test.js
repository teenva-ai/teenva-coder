import test from 'node:test';
import assert from 'node:assert/strict';
import { createBus } from '../src/events/bus.js';
import { handleWebhook } from '../src/payments/webhook.js';

test('answers the provider', () => {
	assert.equal(handleWebhook(createBus(), '{"order_id":1,"status":"paid"}'), 200);
	assert.equal(handleWebhook(createBus(), '{"order_id":1,"status":"pending"}'), 202);
});
