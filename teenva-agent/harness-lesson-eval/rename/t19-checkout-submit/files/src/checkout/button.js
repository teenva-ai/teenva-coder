export function payButton(t, track) {
	return {
		label: t('checkout.pay'),
		click: () => track('checkout.pay', { step: 'pay' }),
	};
}
