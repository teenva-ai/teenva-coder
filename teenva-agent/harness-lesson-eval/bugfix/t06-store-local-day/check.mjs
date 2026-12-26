import assert from 'node:assert/strict';
import { dailyReport } from './src/report.js';
import { bestDay } from './src/summary.js';

const ny = { id: 'ny', utcOffsetMinutes: -300 };
const delhi = { id: 'del', utcOffsetMinutes: 330 };
const sale = (storeId, time, amount) => ({ storeId, time, amount });
assert.deepEqual(dailyReport(ny, [sale('ny', '2025-03-04T04:30:00Z', 500)], '2025-03-03', '2025-03-03'), [{ day: '2025-03-03', total: 500 }]);
const nySales = [sale('ny', '2025-03-03T04:59:00Z', 1), sale('ny', '2025-03-03T05:00:00Z', 20), sale('ny', '2025-03-05T04:59:00Z', 300), sale('ny', '2025-03-05T05:00:00Z', 4000)];
assert.deepEqual(dailyReport(ny, nySales, '2025-03-03', '2025-03-04'), [{ day: '2025-03-03', total: 20 }, { day: '2025-03-04', total: 300 }]);
const delhiSales = [sale('del', '2025-03-02T18:30:00Z', 7), sale('del', '2025-03-03T18:29:00Z', 50), sale('del', '2025-03-03T18:30:00Z', 900)];
assert.deepEqual(dailyReport(delhi, delhiSales, '2025-03-03', '2025-03-03'), [{ day: '2025-03-03', total: 57 }]);
assert.equal(bestDay(delhi, delhiSales, '2025-03-03', '2025-03-04'), '2025-03-04');
assert.deepEqual(dailyReport({ id: 'ldn', utcOffsetMinutes: 0 }, [sale('ldn', '2025-03-03T23:59:00Z', 5)], '2025-03-03', '2025-03-04'), [{ day: '2025-03-03', total: 5 }, { day: '2025-03-04', total: 0 }]);
