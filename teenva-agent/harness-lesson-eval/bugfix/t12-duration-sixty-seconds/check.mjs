import assert from 'node:assert/strict';
import { formatDuration } from './src/format.js';
import { formatCountdown } from './src/countdown.js';

assert.equal(formatDuration(3599.7), '1h 0m 0s');
assert.equal(formatDuration(59.6), '1m 0s');
assert.equal(formatDuration(119.6), '2m 0s');
assert.equal(formatDuration(3599.7, 1), '59m 59.7s');
assert.equal(formatDuration(59.97, 1), '1m 0.0s');
assert.equal(formatDuration(3599.97, 1), '1h 0m 0.0s');
assert.equal(formatDuration(7199.9), '2h 0m 0s');
assert.equal(formatDuration(3599.2), '59m 59s');
assert.equal(formatDuration(59.4), '59s');
assert.equal(formatCountdown(59.7), '0:59');
assert.equal(formatCountdown(3599.7), '59:59');
assert.equal(formatCountdown(65), '1:05');
assert.equal(formatCountdown(0.9), '0:00');
