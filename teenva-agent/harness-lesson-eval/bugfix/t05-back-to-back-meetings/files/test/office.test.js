import test from 'node:test';
import assert from 'node:assert/strict';
import { agenda, bookRoom, createCalendar } from '../src/rooms.js';
import { requestLeave } from '../src/leave.js';

test('a taken room is refused', () => {
	const calendar = createCalendar();
	assert.equal(bookRoom(calendar, 'A', '09:00', '10:00'), true);
	assert.equal(bookRoom(calendar, 'A', '09:30', '10:30'), false);
	assert.equal(bookRoom(calendar, 'B', '09:30', '10:30'), true);
	assert.deepEqual(agenda(calendar, 'A'), ['09:00-10:00']);
});

test('the agenda is in order', () => {
	const calendar = createCalendar();
	bookRoom(calendar, 'A', '14:00', '15:00');
	bookRoom(calendar, 'A', '08:15', '09:00');
	assert.deepEqual(agenda(calendar, 'A'), ['08:15-09:00', '14:00-15:00']);
});

test('leave on separate days', () => {
	const requests = [];
	assert.equal(requestLeave(requests, 'ann', '2025-03-03', '2025-03-07').ok, true);
	assert.equal(requestLeave(requests, 'ann', '2025-03-10', '2025-03-10').ok, true);
	assert.equal(requestLeave(requests, 'bob', '2025-03-03', '2025-03-07').ok, true);
});

test('leave that repeats a day is refused', () => {
	const requests = [];
	requestLeave(requests, 'ann', '2025-03-03', '2025-03-07');
	assert.deepEqual(requestLeave(requests, 'ann', '2025-03-07', '2025-03-12'), { ok: false, reason: 'already off from 2025-03-03 to 2025-03-07' });
});
