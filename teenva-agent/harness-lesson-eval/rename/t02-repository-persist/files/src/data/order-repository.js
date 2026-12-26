import { Repository } from './repository.js';

export class OrderRepository extends Repository {
	findOpen() {
		return [...this.store.values()].filter(order => !order.closed);
	}
}
