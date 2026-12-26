import test from 'node:test';
import assert from 'node:assert/strict';
import { formatDuration } from '../src/format.js';
import { formatCountdown } from '../src/countdown.js';
import { fastestLap, lapLines } from '../src/laps.js';
import { summary } from '../src/workout.js';

test('durations', () => {
	assert.equal(formatDuration(0), '0s');
	assert.equal(formatDuration(42.4), '42s');
	assert.equal(formatDuration(300), '5m 0s');
	assert.equal(formatDuration(3900), '1h 5m 0s');
});

test('laps', () => {
	assert.deepEqual(lapLines([65.5, 125.75]), ['Lap 1: 1m 5.5s', 'Lap 2: 1m 0.3s']);
	assert.equal(fastestLap([65.5, 125.75]), 2);
});

test('the rest timer', () => {
	assert.equal(formatCountdown(65), '1:05');
	assert.equal(formatCountdown(3600), '60:00');
	assert.equal(formatCountdown(-2), '0:00');
});

test('a workout', () => {
	const workout = { name: 'Legs', sets: [{ seconds: 45, rest: 30 }, { seconds: 50 }] };
	assert.equal(summary(workout), 'Legs: 2m 5s, 1m 3s per set');
});
