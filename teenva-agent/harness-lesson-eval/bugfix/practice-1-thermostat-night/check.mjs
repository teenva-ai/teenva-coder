import assert from 'node:assert/strict';
import { createSchedule } from './src/schedule.js';
import { targetAt } from './src/thermostat.js';

const schedule = createSchedule({ mon: [['22:00', 16], ['07:00', 20]], tue: [['08:00', 21]], sat: [['09:00', 21], ['22:00', 17]] });
assert.equal(targetAt(schedule, 'mon', '02:00'), 17);
assert.equal(targetAt(schedule, 'sun', '12:00'), 17);
assert.equal(targetAt(schedule, 'tue', '07:59'), 16);
assert.equal(targetAt(schedule, 'fri', '12:00'), 21);
assert.equal(targetAt(schedule, 'mon', '07:00'), 20);
const single = createSchedule({ wed: [['10:00', 19]] });
assert.equal(targetAt(single, 'wed', '09:00'), 19);
assert.equal(targetAt(single, 'tue', '09:00'), 19);
assert.equal(targetAt(createSchedule({}), 'mon', '12:00'), undefined);
