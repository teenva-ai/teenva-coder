import test from 'node:test';
import assert from 'node:assert/strict';
import { dailyReport } from '../src/report.js';
import { bestDay, toCsv } from '../src/summary.js';

const london = { id: 'ldn', utcOffsetMinutes: 0 };
const sales = [
	{ storeId: 'ldn', time: '2025-03-03T09:00:00Z', amount: 1200 },
	{ storeId: 'ldn', time: '2025-03-03T17:00:00Z', amount: 300 },
	{ storeId: 'ldn', time: '2025-03-05T12:00:00Z', amount: 2000 },
	{ storeId: 'par', time: '2025-03-05T12:00:00Z', amount: 9900 },
];

test('one row for each day', () => {
	assert.deepEqual(dailyReport(london, sales, '2025-03-03', '2025-03-05'), [
		{ day: '2025-03-03', total: 1500 },
		{ day: '2025-03-04', total: 0 },
		{ day: '2025-03-05', total: 2000 },
	]);
});

test('sales outside the period are left out', () => {
	assert.deepEqual(dailyReport(london, sales, '2025-03-04', '2025-03-04'), [{ day: '2025-03-04', total: 0 }]);
});

test('the best day', () => {
	assert.equal(bestDay(london, sales, '2025-03-03', '2025-03-05'), '2025-03-05');
});

test('csv', () => {
	assert.equal(toCsv([{ day: '2025-03-03', total: 1500 }]), 'day,total\n2025-03-03,15.00');
});
