import test from 'node:test';
import assert from 'node:assert/strict';
import { nextStep, STEPS } from '../src/checkout/steps.js';

test('walks through the steps', () => {
	assert.equal(nextStep(STEPS[0]), STEPS[1]);
	assert.equal(nextStep('done'), null);
});
