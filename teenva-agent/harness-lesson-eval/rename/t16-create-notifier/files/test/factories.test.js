import test from 'node:test';
import assert from 'node:assert/strict';
import { createMailer } from '../src/services/factories.js';

test('keeps what was sent', () => {
	const service = createMailer({ clock: { now: () => 'today' } });
	service.send('bo', 'hi');
	assert.deepEqual(service.sent, ['today bo: hi']);
});
