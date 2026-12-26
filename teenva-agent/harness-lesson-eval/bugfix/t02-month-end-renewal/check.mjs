import assert from 'node:assert/strict';
import { createSubscription, renew, resume } from './src/subscription.js';
import { upcoming } from './src/preview.js';

const dates = (plan, start, count) => upcoming(createSubscription('x', plan, start), count);
assert.deepEqual(dates('monthly', '2025-01-31', 3), ['2025-02-28', '2025-03-31', '2025-04-30']);
assert.deepEqual(dates('monthly', '2024-01-30', 3), ['2024-02-29', '2024-03-30', '2024-04-30']);
assert.deepEqual(dates('quarterly', '2025-08-31', 3), ['2025-11-30', '2026-02-28', '2026-05-31']);
assert.deepEqual(dates('yearly', '2024-02-29', 4), ['2025-02-28', '2026-02-28', '2027-02-28', '2028-02-29']);
assert.deepEqual(dates('monthly', '2025-11-15', 3), ['2025-12-15', '2026-01-15', '2026-02-15']);
let sub = renew(createSubscription('x', 'monthly', '2025-01-31'));
assert.equal(sub.nextDate, '2025-03-31');
assert.deepEqual(upcoming(sub, 2), ['2025-03-31', '2025-04-30']);
sub = resume(sub, '2025-06-20');
assert.deepEqual(upcoming(sub, 2), ['2025-07-20', '2025-08-20']);
