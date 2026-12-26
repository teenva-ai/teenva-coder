export const plans = {
	monthly: { months: 1, price: 900 },
	quarterly: { months: 3, price: 2400 },
	yearly: { months: 12, price: 9000 },
};

export function planOf(name) {
	const plan = plans[name];
	if (!plan) {
		throw new Error(`unknown plan: ${name}`);
	}
	return plan;
}
