/** The amount to pay back when the customer returns whole lines. */
export function refundAmount(invoice, names) {
	return invoice.lines
		.filter(line => names.includes(line.name))
		.reduce((total, line) => total + line.net, 0);
}
