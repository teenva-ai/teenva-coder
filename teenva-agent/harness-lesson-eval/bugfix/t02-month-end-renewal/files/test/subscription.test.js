import test from 'node:test';
import assert from 'node:assert/strict';
import { addDays } from '../src/calendar.js';
import { createSubscription, renew, resume } from '../src/subscription.js';
import { upcoming, yearlyCost } from '../src/preview.js';

test('monthly dates in the middle of the month', () => {
	const sub = createSubscription('ann', 'monthly', '2025-11-15');
	assert.deepEqual(upcoming(sub, 3), ['2025-12-15', '2026-01-15', '2026-02-15']);
});

test('monthly dates at the end of the month', () => {
	const sub = createSubscription('bob', 'monthly', '2025-01-31');
	assert.deepEqual(upcoming(sub, 3), ['2025-02-28', '2025-03-31', '2025-04-30']);
});

test('renew counts the payments', () => {
	const sub = renew(renew(createSubscription('cy', 'quarterly', '2025-01-10')));
	assert.equal(sub.renewals, 2);
	assert.equal(sub.nextDate, '2025-10-10');
});

test('resume moves the billing day', () => {
	const sub = resume(renew(createSubscription('di', 'monthly', '2025-01-10')), '2025-06-20');
	assert.deepEqual(upcoming(sub, 2), ['2025-07-20', '2025-08-20']);
});

test('yearly cost and addDays', () => {
	assert.equal(yearlyCost(createSubscription('ed', 'quarterly', '2025-01-10')), 9600);
	assert.equal(addDays('2024-02-28', 2), '2024-03-01');
});
