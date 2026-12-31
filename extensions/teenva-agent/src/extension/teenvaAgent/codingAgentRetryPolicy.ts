/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * When the loop retries a failed model request on its own, and when it moves to the fallback model.
 * Pure on purpose: no editor imports, so a plain unit test covers it. Response types are the string
 * values of `ChatFetchResponseType`.
 */

/** Failures that a repeat can fix: the connection broke, the server errored, or the reply was malformed. */
const TRANSIENT_TYPES = new Set(['networkError', 'failed', 'unknown', 'agent_failed_dependency']);

export const CODING_AGENT_MAX_RETRIES = 3;
/** The fallback model is tried from the second retry on, so one blip does not change models. */
export const CODING_AGENT_FALLBACK_AFTER = 2;
const MAX_BACKOFF_MS = 15_000;

export interface RetryInput {
	/** `ChatFetchResponseType` value of the failed response. */
	responseType: string;
	/** From `codingAgentRetryClass`: `overflow`, `auth`, `retryable`, ... */
	retryClass: string;
	/** Retries already made for this turn. */
	attempts: number;
	/** The editor is in auto-approve or autopilot mode (these always retried before). */
	autoMode: boolean;
	/** The Teenva coding-agent policies are on (`teenva.agent.codingPolicies.enabled`). */
	policiesOn: boolean;
	max?: number;
	/** Raw `Retry-After` header when the provider sent one (seconds or HTTP-date). */
	retryAfter?: string;
}

/**
 * Retry a transient failure. Auto-approve and autopilot already did; with the Teenva policies on, the
 * other modes do too, and the user sees a "retrying" message. Overflow and auth errors are never retried
 * here: overflow is handled by compaction and a bad key will not fix itself. A rate limit is retried when
 * the provider sent Retry-After (P0-C.9.F2).
 */
export function shouldRetryTransient(input: RetryInput): boolean {
	if (!input.autoMode && !input.policiesOn) {
		return false;
	}
	if (input.attempts >= (input.max ?? CODING_AGENT_MAX_RETRIES)) {
		return false;
	}
	if (input.retryClass === 'overflow' || input.retryClass === 'auth') {
		return false;
	}
	if (input.responseType === 'rateLimited') {
		return Boolean(input.retryAfter) || input.autoMode;
	}
	if (input.autoMode) {
		return true;
	}
	return TRANSIENT_TYPES.has(input.responseType);
}

/** The model id to use for the next request, or undefined to keep the selected model. */
export function fallbackModelFor(attempts: number, fallbackModel: string | undefined): string | undefined {
	const model = fallbackModel?.trim();
	return model && attempts >= CODING_AGENT_FALLBACK_AFTER ? model : undefined;
}

/** The line shown in chat while a request is retried. */
export function retryNotice(attempts: number, max: number, fallback: string | undefined): string {
	const base = `Model unavailable, retrying (${attempts} of ${max})`;
	return fallback ? `${base} with the fallback model ${fallback}\u2026` : `${base}\u2026`;
}

/**
 * Wait before the next attempt: honour Retry-After when present, otherwise exponential backoff with jitter.
 * Cap 15 s. Pure except for Math.random.
 */
export function retryDelayMs(attempts: number, retryAfter?: string, random: () => number = Math.random): number {
	const fromHeader = parseRetryAfterMs(retryAfter);
	const base = fromHeader ?? Math.min(1000 * 2 ** Math.max(0, attempts - 1), MAX_BACKOFF_MS);
	const jitter = Math.floor(random() * Math.min(250, Math.max(50, base * 0.2)));
	return Math.min(base + jitter, MAX_BACKOFF_MS);
}

/** Parse a `Retry-After` header (seconds or HTTP-date) into milliseconds. */
export function parseRetryAfterMs(header: string | undefined, now = Date.now()): number | undefined {
	if (!header) {
		return undefined;
	}
	const trimmed = header.trim();
	if (/^\d+(\.\d+)?$/.test(trimmed)) {
		return Math.min(Math.round(Number(trimmed) * 1000), MAX_BACKOFF_MS);
	}
	const when = Date.parse(trimmed);
	if (!Number.isNaN(when)) {
		return Math.min(Math.max(0, when - now), MAX_BACKOFF_MS);
	}
	return undefined;
}
