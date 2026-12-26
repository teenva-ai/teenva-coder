export function payButton(t, track) {
	return {
		label: t('checkout.submit'),
		click: () => track('checkout.pay', { step: 'pay' }),
	};
}
