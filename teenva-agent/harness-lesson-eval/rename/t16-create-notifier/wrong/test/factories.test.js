import test from 'node:test';
import assert from 'node:assert/strict';
import { createNotifier } from '../src/services/factories.js';

test('keeps what was sent', () => {
	const service = createNotifier({ clock: { now: () => 'today' } });
	service.send('bo', 'hi');
	assert.deepEqual(service.sent, ['today bo: hi']);
});
