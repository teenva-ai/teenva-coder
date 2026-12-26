import test from 'node:test';
import assert from 'node:assert/strict';
import { easeSoft, easeSoftOut } from '../src/easing/curves.js';

test('starts and ends at the right place', () => {
	for (const ease of [easeSoft, easeSoftOut]) {
		assert.equal(ease(0), 0);
		assert.equal(ease(1), 1);
	}
});
