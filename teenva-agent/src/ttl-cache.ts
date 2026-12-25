/**
 * Small keyed cache with a time-to-live. Concurrent callers for one key share a single load.
 * A load that throws is not cached, so the next call tries again.
 */
export class TtlCache<T> {
	private readonly entries = new Map<string, { value: Promise<T>; expires: number }>();

	private readonly ttlMs: number;
	private readonly now: () => number;
	private readonly maxEntries: number;

	constructor(ttlMs: number, now: () => number = Date.now, maxEntries = 8) {
		this.ttlMs = ttlMs;
		this.now = now;
		this.maxEntries = maxEntries;
	}

	get(key: string, load: () => Promise<T>): Promise<T> {
		const hit = this.entries.get(key);
		if (hit && hit.expires > this.now()) {
			return hit.value;
		}
		const value = load();
		this.entries.set(key, { value, expires: this.now() + this.ttlMs });
		value.catch(() => {
			if (this.entries.get(key)?.value === value) {
				this.entries.delete(key);
			}
		});
		this.trim();
		return value;
	}

	clear(key?: string): void {
		if (key === undefined) {
			this.entries.clear();
		} else {
			this.entries.delete(key);
		}
	}

	clearMatching(predicate: (key: string) => boolean): void {
		for (const key of [...this.entries.keys()]) {
			if (predicate(key)) {
				this.entries.delete(key);
			}
		}
	}

	get size(): number {
		return this.entries.size;
	}

	private trim(): void {
		while (this.entries.size > this.maxEntries) {
			const oldest = this.entries.keys().next().value;
			if (oldest === undefined) {
				return;
			}
			this.entries.delete(oldest);
		}
	}
}
