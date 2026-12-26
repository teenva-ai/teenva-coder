import test from 'node:test';
import assert from 'node:assert/strict';
import { translator } from '../src/i18n/translate.js';
import { payButton } from '../src/checkout/button.js';

test('labels the button', () => {
	assert.equal(payButton(translator('de'), () => {}).label, 'Jetzt zahlen');
	assert.equal(translator('fr')('checkout.done'), 'Thank you');
});
