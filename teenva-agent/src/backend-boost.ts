/**
 * The seam between the portable coding agent and the Teenva backend.
 *
 * Every coding-intelligence feature has a local implementation that works with any model and no account. When the
 * user is signed in to Teenva and the server advertises the feature, the same feature can be served by the backend
 * instead (or in addition), which is better informed: a larger knowledge base, a model tuned for the job, state that
 * lasts across sessions. A feature must call `BackendBoost.post` and fall back to its local path on `undefined`.
 * It must never require the backend, and a backend failure must never reach the user as an error.
 */

import { remoteJson, remoteRequest, type RemoteClient, type RemoteResponse } from './remote.ts';

export type BoostFeature =
	| 'knowledge'
	| 'requirements'
	| 'review'
	| 'security_scan'
	| 'plans'
	| 'project_overview'
	| 'refactor_signals'
	| 'error_signatures';

export interface BoostOptions {
	/** Return false to force the local path everywhere (a user setting, or an A/B run). Default: always on. */
	enabled?: () => boolean;
	/** How long the capability answer is trusted. Default five minutes. */
	ttlMs?: number;
	/** How long a feature that just failed is left alone. Default one minute. */
	backoffMs?: number;
	now?: () => number;
}

export class BackendBoost {
	private features: { at: number; map: Partial<Record<BoostFeature, boolean>>; extras: Record<string, unknown> } | undefined;
	private readonly downUntil = new Map<BoostFeature, number>();

	private readonly resolve: () => Promise<RemoteClient | undefined>;
	private readonly options: BoostOptions;

	constructor(resolve: () => Promise<RemoteClient | undefined>, options: BoostOptions = {}) {
		this.resolve = resolve;
		this.options = options;
	}

	private now(): number {
		return (this.options.now ?? Date.now)();
	}

	/** Forget what the server said, for example after the user signs in or out. */
	reset(): void {
		this.features = undefined;
		this.downUntil.clear();
	}

	async has(feature: BoostFeature): Promise<boolean> {
		if (this.options.enabled && !this.options.enabled()) {
			return false;
		}
		if ((this.downUntil.get(feature) ?? 0) > this.now()) {
			return false;
		}
		return (await this.ensureFeatures()).map[feature] === true;
	}

	private async ensureFeatures() {
		const ttl = this.options.ttlMs ?? 300_000;
		if (!this.features || this.now() - this.features.at > ttl) {
			this.features = await this.fetchFeatures();
		}
		return this.features;
	}

	/**
	 * A sibling key of `features` in the capabilities answer, for example `knowledge: { pack_version, pack_hash }`.
	 * Undefined when the server does not send it, the user is signed out, or the capabilities call failed.
	 */
	async capability(name: string): Promise<unknown> {
		if (this.options.enabled && !this.options.enabled()) {
			return undefined;
		}
		return (await this.ensureFeatures()).extras[name];
	}

	/**
	 * One raw request to a boosted feature: undefined when the feature is off or the call could not be made (no throw).
	 * The caller reads the status (a 304 is a normal answer) and owns its own failure policy; this does not back off.
	 */
	async request(feature: BoostFeature, method: 'GET' | 'POST', path: string, options: { body?: unknown; headers?: Record<string, string>; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<RemoteResponse | undefined> {
		if (!await this.has(feature)) {
			return undefined;
		}
		try {
			const remote = await this.resolve();
			if (!remote) {
				return undefined;
			}
			const signals = [AbortSignal.timeout(options.timeoutMs ?? 20_000), ...(options.signal ? [options.signal] : [])];
			const signal = signals.length === 1 ? signals[0] : typeof AbortSignal.any === 'function' ? AbortSignal.any(signals) : signals[0];
			return await remoteRequest(remote, method, path, { body: options.body, headers: options.headers, signal });
		} catch {
			return undefined;
		}
	}

	private async fetchFeatures(): Promise<{ at: number; map: Partial<Record<BoostFeature, boolean>>; extras: Record<string, unknown> }> {
		const at = this.now();
		try {
			const remote = await this.resolve();
			if (!remote) {
				return { at, map: {}, extras: {} };
			}
			const response = await remoteJson(withTimeout(remote, 4_000), '/agent-tools/capabilities', {});
			if (response.status < 200 || response.status >= 300) {
				return { at, map: {}, extras: {} };
			}
			const parsed = JSON.parse(response.text) as { features?: Record<string, unknown> } & Record<string, unknown>;
			const map: Partial<Record<BoostFeature, boolean>> = {};
			for (const [name, value] of Object.entries(parsed.features ?? {})) {
				map[name as BoostFeature] = value === true;
			}
			const extras: Record<string, unknown> = {};
			for (const [name, value] of Object.entries(parsed)) {
				if (name !== 'features' && name !== 'version') {
					extras[name] = value;
				}
			}
			return { at, map, extras };
		} catch {
			return { at, map: {}, extras: {} };
		}
	}

	/** The parsed JSON reply, or undefined when the feature is off, the user is signed out, or anything fails. */
	async post<T>(feature: BoostFeature, path: string, body: unknown, timeoutMs = 20_000): Promise<T | undefined> {
		if (!await this.has(feature)) {
			return undefined;
		}
		try {
			const remote = await this.resolve();
			if (!remote) {
				return undefined;
			}
			const response = await remoteJson(withTimeout(remote, timeoutMs), path, body);
			if (response.status < 200 || response.status >= 300) {
				this.downUntil.set(feature, this.now() + (this.options.backoffMs ?? 60_000));
				return undefined;
			}
			return JSON.parse(response.text) as T;
		} catch {
			this.downUntil.set(feature, this.now() + (this.options.backoffMs ?? 60_000));
			return undefined;
		}
	}
}

function withTimeout(remote: RemoteClient, ms: number): RemoteClient {
	const base = remote.fetchImpl ?? fetch;
	return { ...remote, fetchImpl: (url, init) => base(url, { ...init, signal: AbortSignal.timeout(ms) }) };
}
