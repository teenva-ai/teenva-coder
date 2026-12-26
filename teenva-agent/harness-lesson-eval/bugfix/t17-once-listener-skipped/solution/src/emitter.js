/**
 * Calls listeners in the order in which they were added.
 * After `off` a listener is not called any more, also when the event is just being sent.
 */
export class Emitter {
	#listeners = new Map();

	on(event, listener) {
		const list = this.#listeners.get(event) ?? [];
		list.push({ listener, once: false });
		this.#listeners.set(event, list);
		return () => this.off(event, listener);
	}

	once(event, listener) {
		const list = this.#listeners.get(event) ?? [];
		list.push({ listener, once: true });
		this.#listeners.set(event, list);
		return () => this.off(event, listener);
	}

	off(event, listener) {
		const list = this.#listeners.get(event) ?? [];
		const index = list.findIndex(entry => entry.listener === listener);
		if (index >= 0) {
			list.splice(index, 1);
		}
	}

	emit(event, payload) {
		const list = this.#listeners.get(event) ?? [];
		for (const entry of [...list]) {
			if (!list.includes(entry)) {
				continue;
			}
			if (entry.once) {
				list.splice(list.indexOf(entry), 1);
			}
			entry.listener(payload);
		}
	}

	count(event) {
		return this.#listeners.get(event)?.length ?? 0;
	}
}
