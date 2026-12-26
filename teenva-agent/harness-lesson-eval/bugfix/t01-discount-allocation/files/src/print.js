import { formatCents } from './money.js';

export function printInvoice(invoice) {
	const rows = invoice.lines.map(line => `${line.quantity} x ${line.name}  ${formatCents(line.net)}`);
	return [...rows, `Discount  ${formatCents(-invoice.discountTotal)}`, `Total  ${formatCents(invoice.total)}`].join('\n');
}
