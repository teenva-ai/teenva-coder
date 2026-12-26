export class Cache {
	#entries = new Map();

	constructor(limit = 100) {
		this.limit = limit;
	}

	get(key) {
		return this.#entries.get(key);
	}

	set(key, value) {
		if (this.#entries.size >= this.limit && !this.#entries.has(key)) {
			this.#entries.delete(this.#entries.keys().next().value);
		}
		this.#entries.set(key, value);
	}

	delete(key) {
		this.#entries.delete(key);
	}

	clear() {
		this.#entries.clear();
	}
}

export const priceCache = new Cache();
