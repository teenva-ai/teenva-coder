export function exportOpenOrders(orders, exporter) {
	return exporter.save('open-orders', orders.findOpen());
}
