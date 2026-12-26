const euros = cents => (cents / 100).toFixed(2);

/** The lines at the bottom of the receipt. */
export function receipt({ goods, shipping, total, saved }) {
	const lines = [`Goods ${euros(goods)}`, `Shipping ${shipping === 0 ? 'free' : euros(shipping)}`, `Total ${euros(total)}`];
	return saved > 0 ? [...lines, `You saved ${euros(saved)}`] : lines;
}
