export function funnel(events) {
	const count = name => events.filter(event => event === name).length;
	return { paid: count('checkout.pay'), done: count('checkout.done') };
}
