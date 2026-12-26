import assert from 'node:assert/strict';
import { agenda, bookRoom, createCalendar } from './src/rooms.js';
import { requestLeave } from './src/leave.js';

const calendar = createCalendar();
assert.equal(bookRoom(calendar, 'A', '09:00', '10:00'), true);
assert.equal(bookRoom(calendar, 'A', '10:00', '11:00'), true);
assert.equal(bookRoom(calendar, 'A', '08:00', '09:00'), true);
assert.equal(bookRoom(calendar, 'A', '10:59', '11:30'), false);
assert.equal(bookRoom(calendar, 'A', '09:15', '09:45'), false);
assert.equal(bookRoom(calendar, 'A', '07:00', '12:00'), false);
assert.deepEqual(agenda(calendar, 'A'), ['08:00-09:00', '09:00-10:00', '10:00-11:00']);
const requests = [];
assert.equal(requestLeave(requests, 'ann', '2025-03-03', '2025-03-07').ok, true);
assert.equal(requestLeave(requests, 'ann', '2025-03-07', '2025-03-12').ok, false);
assert.equal(requestLeave(requests, 'ann', '2025-03-01', '2025-03-03').ok, false);
assert.equal(requestLeave(requests, 'ann', '2025-03-08', '2025-03-08').ok, true);
assert.equal(requestLeave(requests, 'ann', '2025-03-08', '2025-03-08').ok, false);
