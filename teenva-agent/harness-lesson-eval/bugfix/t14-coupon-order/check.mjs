import assert from 'node:assert/strict';
import { FREESHIP, SAVE500, TEN, TWENTY } from './src/catalog.js';
import { checkout } from './src/checkout.js';

assert.deepEqual(checkout(10000, [SAVE500, TEN]), { goods: 8500, shipping: 490, total: 8990, saved: 1500 });
assert.equal(checkout(10000, [TEN, SAVE500]).total, 8990);
assert.equal(checkout(10000, [SAVE500, TWENTY, TEN]).goods, 6700);
assert.equal(checkout(5200, [FREESHIP, SAVE500]).shipping, 490);
assert.equal(checkout(5200, [FREESHIP, TEN]).shipping, 490);
assert.equal(checkout(6000, [FREESHIP, SAVE500, TEN]).shipping, 490);
assert.equal(checkout(6200, [FREESHIP, SAVE500, TEN]).total, 5080);
