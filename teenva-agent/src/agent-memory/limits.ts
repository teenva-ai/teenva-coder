import { totalmem } from 'node:os';

const MB = 1024 * 1024;

export const MIN_MEMORY_MB = 16;
export const MAX_MEMORY_MB = 64;
/** Above this many files the in-RAM fallback search indexes fewer symbols. */
export const LARGE_WORKSPACE_FILES = 20_000;

export interface MemoryLimits {
	total: number;
	workspace: number;
	tasks: number;
}

/** 0.25 % of the computer's RAM, between 16 MB and 64 MB, unless the user set a size. */
export function memoryLimits(settingMB?: number, ramBytes: number = totalmem()): MemoryLimits {
	const chosen = typeof settingMB === 'number' && Number.isFinite(settingMB) && settingMB > 0
		? Math.max(8, Math.floor(settingMB))
		: Math.min(MAX_MEMORY_MB, Math.max(MIN_MEMORY_MB, Math.floor(ramBytes * 0.0025 / MB)));
	const total = chosen * MB;
	const workspace = Math.floor(total * 0.7);
	return { total, workspace, tasks: total - workspace };
}

/** Rough size of a string in the JavaScript heap. */
export function textBytes(text: string | undefined): number {
	return text ? text.length * 2 + 32 : 0;
}

/** A least-recently-used cache bounded by bytes. */
export class ByteCache<V> {
	private readonly entries = new Map<string, { value: V; bytes: number }>();
	private used = 0;
	private limit: number;

	constructor(limit: number) {
		this.limit = limit;
	}

	get bytes(): number {
		return this.used;
	}

	get size(): number {
		return this.entries.size;
	}

	get(key: string): V | undefined {
		const entry = this.entries.get(key);
		if (!entry) {
			return undefined;
		}
		this.entries.delete(key);
		this.entries.set(key, entry);
		return entry.value;
	}

	peek(key: string): V | undefined {
		return this.entries.get(key)?.value;
	}

	set(key: string, value: V, bytes: number): void {
		this.delete(key);
		if (bytes > this.limit) {
			return;
		}
		this.entries.set(key, { value, bytes });
		this.used += bytes;
		this.trim(this.limit);
	}

	delete(key: string): void {
		const entry = this.entries.get(key);
		if (entry) {
			this.used -= entry.bytes;
			this.entries.delete(key);
		}
	}

	/** Drops the oldest entries until at most `target` bytes are left. */
	trim(target: number): void {
		for (const key of this.entries.keys()) {
			if (this.used <= target) {
				break;
			}
			this.delete(key);
		}
	}

	resize(limit: number): void {
		this.limit = limit;
		this.trim(limit);
	}

	clear(): void {
		this.entries.clear();
		this.used = 0;
	}

	keys(): string[] {
		return [...this.entries.keys()];
	}
}

/** Frees memory in the given order until the total is under the limit. */
export function evictInOrder(limit: number, tiers: ReadonlyArray<{ bytes: () => number; trim: (target: number) => void }>): void {
	let total = tiers.reduce((sum, tier) => sum + tier.bytes(), 0);
	for (const tier of tiers) {
		if (total <= limit) {
			return;
		}
		const before = tier.bytes();
		tier.trim(Math.max(0, before - (total - limit)));
		total -= before - tier.bytes();
	}
}
