import assert from 'node:assert/strict';
const { translator } = await import('./src/i18n/translate.js');
const { payButton } = await import('./src/checkout/button.js');
const { progress } = await import('./src/checkout/progress.js');
const { STEPS } = await import('./src/checkout/steps.js');
const { accountMenu } = await import('./src/account/menu.js');
const { funnel } = await import('./src/tracking/funnel.js');
const labels = { en: 'Pay now', de: 'Jetzt zahlen', fr: 'Payer' };
for (const [language, label] of Object.entries(labels)) {
	const t = translator(language);
	assert.equal(t('checkout.submit'), label);
	assert.equal(t('checkout.pay'), 'checkout.pay');
	assert.equal(payButton(t, () => {}).label, label);
}
assert.equal(progress(translator('de'), STEPS[1]), 'Deine Adresse > [Jetzt zahlen] > Danke');
assert.deepEqual(accountMenu(translator('fr')), ['Moyens de paiement']);
const events = [];
payButton(translator('en'), name => events.push(name)).click();
assert.deepEqual(events, ['checkout.pay']);
assert.deepEqual(funnel(['checkout.pay', 'checkout.done', 'checkout.pay']), { paid: 2, done: 1 });
