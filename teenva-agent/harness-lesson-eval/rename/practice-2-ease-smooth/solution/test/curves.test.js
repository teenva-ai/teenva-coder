import test from 'node:test';
import assert from 'node:assert/strict';
import { easeSmooth, easeSoftOut } from '../src/easing/curves.js';

test('starts and ends at the right place', () => {
	for (const ease of [easeSmooth, easeSoftOut]) {
		assert.equal(ease(0), 0);
		assert.equal(ease(1), 1);
	}
});
