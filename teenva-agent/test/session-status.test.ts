import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compactCount, sessionStatus } from '../src/session-status.ts';
import type { MetricsLine } from '../src/turn-timing.ts';

const steady = (count: number): MetricsLine[] => Array.from({ length: count }, (_, turn) => ({ turn, ttftMs: 600, promptTokens: 20_000, tokensPerSec: 98 }));

describe('session status', () => {
	it('formats the status bar from the latest turn', () => {
		const status = sessionStatus([...steady(3), { turn: 3, ttftMs: 500, promptTokens: 43_000, tokensPerSec: 99.4 }], 128_000);
		assert.equal(status.text, '43k/128k · 99 tok/s');
		assert.equal(Math.round((status.fill ?? 0) * 100), 34);
		assert.deepEqual(status.warnings, []);
		assert.match(status.tooltip, /43,000 of 128,000/);
	});

	it('has a plain text before any turn', () => {
		assert.equal(sessionStatus([], 128_000).text, 'no turns yet');
	});

	it('warns when the context is nearly full', () => {
		const status = sessionStatus([{ turn: 0, promptTokens: 110_000 }], 128_000);
		assert.match(status.warnings[0], /86% of the context window/);
	});

	it('warns on a slow first token against the session median, only with enough history', () => {
		const slow: MetricsLine = { turn: 9, ttftMs: 9_000, promptTokens: 20_000 };
		assert.match(sessionStatus([...steady(5), slow], 128_000).warnings[0], /Time to first token was 9.0s, 15.0x/);
		assert.deepEqual(sessionStatus([...steady(2), slow], 128_000).warnings, []);
		assert.deepEqual(sessionStatus([...steady(5), { turn: 9, ttftMs: 2_000 }], 128_000).warnings, []);
	});

	it('warns when the prompt grew well beyond the median', () => {
		const status = sessionStatus([...steady(5), { turn: 9, ttftMs: 600, promptTokens: 45_000 }], 128_000);
		assert.match(status.warnings[0], /prompt grew to 45k tokens, 2.3x/);
	});

	it('counts compactly', () => {
		assert.deepEqual([compactCount(950), compactCount(43_000), compactCount(1_500_000)], ['950', '43k', '1.5M']);
	});
});
