import test from 'node:test';
import assert from 'node:assert/strict';
import { createSchedule } from '../src/schedule.js';
import { targetAt } from '../src/thermostat.js';
import { shouldHeat } from '../src/heating.js';

const schedule = createSchedule({
	mon: [['22:00', 16], ['07:00', 20]],
	tue: [['08:00', 21]],
	sat: [['09:00', 21], ['22:00', 16]],
});

test('during the day', () => {
	assert.equal(targetAt(schedule, 'mon', '07:00'), 20);
	assert.equal(targetAt(schedule, 'mon', '21:59'), 20);
	assert.equal(targetAt(schedule, 'mon', '23:00'), 16);
});

test('nothing is planned at all', () => {
	assert.equal(targetAt(createSchedule({}), 'mon', '12:00'), undefined);
});

test('heating', () => {
	assert.equal(shouldHeat(schedule, 'sat', '10:00', 18, false), true);
	assert.equal(shouldHeat(schedule, 'sat', '10:00', 21.2, true), true);
	assert.equal(shouldHeat(schedule, 'sat', '10:00', 22, true), false);
});

test('the last entry of the week', () => {
	assert.equal(targetAt(schedule, 'sat', '23:59'), 16);
});

test('an unknown day', () => {
	assert.throws(() => targetAt(schedule, 'moon', '10:00'), /unknown day/);
});
