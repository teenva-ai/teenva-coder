import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { SYSTEM_PROMPT } from '../src/prompt.ts';
import { baselineFrom, baselineStatus, BASELINE_FILE, compareToBaseline, promptHash, readBaseline } from '../src/harness/prompt-eval.ts';
import type { HarnessScorecard } from '../src/harness/types.ts';

function card(passRate: number, multiFileRate = 1, testPassRate = 1): HarnessScorecard {
	return { generatedAt: 'now', driver: 'live', total: 10, passed: Math.round(passRate * 10), passRate, multiFileRate, refuseRate: 1, testPassRate, failureCounts: {}, tasks: [] };
}

test('the baseline averages the runs', () => {
	const baseline = baselineFrom([card(0.8), card(1)], 'v2', new Date('2026-01-01T00:00:00Z'));
	assert.equal(baseline.runs, 2);
	assert.ok(Math.abs(baseline.passRate - 0.9) < 1e-9);
	assert.equal(baseline.addendum, 'v2');
	assert.equal(baseline.promptHash, promptHash(SYSTEM_PROMPT));
});

test('a drop beyond the tolerance is a regression and a small one is not', () => {
	const baseline = baselineFrom([card(0.9)], 'off');
	assert.equal(compareToBaseline(baselineFrom([card(0.85)], 'off'), baseline).ok, true);
	const worse = compareToBaseline(baselineFrom([card(0.6, 0.5)], 'off'), baseline);
	assert.equal(worse.ok, false);
	assert.equal(worse.problems.length, 2);
});

test('a changed prompt is reported', () => {
	const baseline = baselineFrom([card(0.9)], 'off', new Date(), 'old prompt');
	const candidate = baselineFrom([card(0.9)], 'off');
	assert.equal(compareToBaseline(candidate, baseline).promptChanged, true);
	assert.equal(baselineStatus(baseline).scored, false);
	assert.equal(baselineStatus(undefined).scored, false);
});

test('SYSTEM_PROMPT matches the prompt the live baseline was scored with', async () => {
	const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', BASELINE_FILE);
	const status = baselineStatus(await readBaseline(file));
	assert.equal(status.scored, true, status.detail);
});
