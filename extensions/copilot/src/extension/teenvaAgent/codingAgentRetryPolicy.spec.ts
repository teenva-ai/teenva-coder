/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { expect, test } from 'vitest';
import { fallbackModelFor, parseRetryAfterMs, retryDelayMs, retryNotice, shouldRetryTransient } from './codingAgentRetryPolicy';

const base = { responseType: 'networkError', retryClass: 'retryable', attempts: 0, autoMode: false, policiesOn: true };

test('a transient failure is retried in the default mode when the Teenva policies are on', () => {
	expect(shouldRetryTransient(base)).toBe(true);
	expect(shouldRetryTransient({ ...base, responseType: 'failed' })).toBe(true);
});

test('nothing is retried with the policies off outside auto modes', () => {
	expect(shouldRetryTransient({ ...base, policiesOn: false })).toBe(false);
	expect(shouldRetryTransient({ ...base, policiesOn: false, autoMode: true })).toBe(true);
});

test('a bad request, overflow and auth errors are not retried in the default mode', () => {
	expect(shouldRetryTransient({ ...base, responseType: 'badRequest' })).toBe(false);
	expect(shouldRetryTransient({ ...base, retryClass: 'overflow' })).toBe(false);
	expect(shouldRetryTransient({ ...base, retryClass: 'auth' })).toBe(false);
});

test('a rate limit is retried when Retry-After is present, or in auto mode', () => {
	expect(shouldRetryTransient({ ...base, responseType: 'rateLimited' })).toBe(false);
	expect(shouldRetryTransient({ ...base, responseType: 'rateLimited', retryAfter: '2' })).toBe(true);
	expect(shouldRetryTransient({ ...base, responseType: 'rateLimited', autoMode: true })).toBe(true);
});

test('retries stop at the limit', () => {
	expect(shouldRetryTransient({ ...base, attempts: 2 })).toBe(true);
	expect(shouldRetryTransient({ ...base, attempts: 3 })).toBe(false);
	expect(shouldRetryTransient({ ...base, attempts: 1, max: 1 })).toBe(false);
});

test('the fallback model starts on the second retry and only when one is set', () => {
	expect(fallbackModelFor(0, 'teenva-ai-mini')).toBeUndefined();
	expect(fallbackModelFor(1, 'teenva-ai-mini')).toBeUndefined();
	expect(fallbackModelFor(2, 'teenva-ai-mini')).toBe('teenva-ai-mini');
	expect(fallbackModelFor(2, '  ')).toBeUndefined();
	expect(fallbackModelFor(3, undefined)).toBeUndefined();
});

test('the retry notice says the model is unavailable', () => {
	expect(retryNotice(1, 3, undefined)).toBe('Model unavailable, retrying (1 of 3)\u2026');
	expect(retryNotice(2, 3, 'teenva-ai-mini')).toContain('with the fallback model teenva-ai-mini');
});

test('backoff grows exponentially with jitter and honours Retry-After', () => {
	expect(parseRetryAfterMs('2')).toBe(2000);
	expect(parseRetryAfterMs('Fri, 31 Dec 1999 23:59:59 GMT', Date.parse('Fri, 31 Dec 1999 23:59:58 GMT'))).toBe(1000);
	expect(retryDelayMs(1, undefined, () => 0)).toBe(1000);
	expect(retryDelayMs(2, undefined, () => 0)).toBe(2000);
	expect(retryDelayMs(1, '3', () => 0)).toBe(3000);
});
