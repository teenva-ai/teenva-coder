import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { runHarnessTask, type HarnessTask } from '../src/harness/index.ts';
import { main as metricsMain, metricsFiles } from '../src/metrics-report.ts';
import {
	formatMetricsSummary,
	parseMetricsJsonl,
	roundTimingFields,
	summarizeMetrics,
	type MetricsLine,
} from '../src/turn-timing.ts';

describe('turn timing fields', () => {
	it('splits a round into prompt build, time to first token, and decode', () => {
		const fields = roundTimingFields({
			roundStart: 1_000,
			fetchStart: 1_400,
			firstTokenAt: 3_400,
			fetchEnd: 5_400,
			previousFetchEnd: 600,
			usage: { prompt_tokens: 9_000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 8_000 } },
		});
		assert.equal(fields.preFetchMs, 400);
		assert.equal(fields.ttftMs, 2_000);
		assert.equal(fields.decodeMs, 2_000);
		assert.equal(fields.modelMs, 4_000);
		assert.equal(fields.gapMs, 800);
		assert.equal(fields.promptTokens, 9_000);
		assert.equal(fields.completionTokens, 200);
		assert.equal(fields.cachedTokens, 8_000);
		assert.equal(fields.tokensPerSec, 100);
	});

	it('leaves out what was not measured and never goes negative', () => {
		const fields = roundTimingFields({ roundStart: 10, fetchStart: 5, fetchEnd: 5 });
		assert.equal(fields.preFetchMs, 0);
		assert.equal(fields.modelMs, 0);
		assert.equal('ttftMs' in fields, false);
		assert.equal('gapMs' in fields, false);
		assert.equal('promptTokens' in fields, false);
		assert.equal('tokensPerSec' in fields, false);
	});

	it('ignores a usage block with non-numeric values', () => {
		const fields = roundTimingFields({
			roundStart: 0, fetchStart: 0, fetchEnd: 10, firstTokenAt: 5,
			usage: { prompt_tokens: Number.NaN, completion_tokens: -1 },
		});
		assert.equal('promptTokens' in fields, false);
		assert.equal('completionTokens' in fields, false);
	});
});

describe('metrics summary', () => {
	const slowSession: MetricsLine[] = Array.from({ length: 8 }, (_, index) => ({
		turn: index + 1,
		preFetchMs: 300,
		modelMs: 2_000,
		ttftMs: 6_000,
		decodeMs: 1_000,
		gapMs: index === 0 ? undefined : 4_000,
		promptTokens: 30_000,
		completionTokens: 50,
		cachedTokens: 0,
		tokensPerSec: 10,
		toolCounts: { read_file: 1, grep_search: index % 2 },
	}));

	it('parses jsonl and skips a half-written last line', () => {
		const lines = parseMetricsJsonl('{"turn":1,"modelMs":5}\n{"turn":2,"modelMs":7}\n{"turn":3,"mod');
		assert.deepEqual(lines.map(line => line.turn), [1, 2]);
	});

	it('totals time and says what dominates a slow session', () => {
		const summary = summarizeMetrics(slowSession);
		assert.equal(summary.turns, 8);
		assert.equal(summary.modelMs, 16_000);
		assert.equal(summary.outsideModelMs, 300 + 7 * 4_000);
		assert.equal(summary.dominant, 'outside_model');
		assert.equal(summary.avgPromptTokens, 30_000);
		assert.equal(summary.cacheRate, 0);
		assert.equal(summary.toolCounts.read_file, 8);
		const text = summary.findings.join('\n');
		assert.match(text, /8 model turns/);
		assert.match(text, /outside the model/);
		assert.match(text, /time to first token/);
		assert.match(text, /30000 tokens/);
		assert.match(text, /cache hit rate/);
		assert.match(text, /tokens\/s/);
	});

	it('reports no cause for a quick session and handles an empty one', () => {
		const quick = summarizeMetrics([
			{ turn: 1, preFetchMs: 100, modelMs: 800, ttftMs: 300, promptTokens: 3_000, completionTokens: 120, tokensPerSec: 40 },
			{ turn: 2, preFetchMs: 50, modelMs: 600, gapMs: 200, ttftMs: 250, promptTokens: 3_200, completionTokens: 60, tokensPerSec: 45 },
		]);
		assert.equal(quick.dominant, 'model');
		assert.match(quick.findings[0]!, /No single cause/);
		const empty = summarizeMetrics([]);
		assert.equal(empty.turns, 0);
		assert.equal(empty.findings.length, 0);
	});

	it('counts retries and nudges by class', () => {
		const summary = summarizeMetrics([
			{ turn: 1, retryClass: 'none' }, { turn: 2, retryClass: 'verify_nudge' }, { turn: 3, retryClass: 'verify_nudge' }, { turn: 4, retryClass: 'output_limit' },
		]);
		assert.deepEqual(summary.retryCounts, { verify_nudge: 2, output_limit: 1 });
		assert.match(formatMetricsSummary('s', summary), /verify_nudge x2, output_limit x1/);
	});

	it('formats a readable block', () => {
		const text = formatMetricsSummary('s1.metrics.jsonl', summarizeMetrics(slowSession));
		assert.match(text, /^s1\.metrics\.jsonl/);
		assert.match(text, /turns 8/);
		assert.match(text, /prefix cache hit 0%/);
	});
});

describe('metrics report command', () => {
	it('finds files in a directory and reports on them', async () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'teenva-metrics-'));
		try {
			writeFileSync(path.join(dir, 'a.metrics.jsonl'), '{"turn":1,"preFetchMs":10,"modelMs":100,"promptTokens":500}\n');
			writeFileSync(path.join(dir, 'other.txt'), 'x');
			assert.deepEqual((await metricsFiles(dir)).map(file => path.basename(file)), ['a.metrics.jsonl']);
			assert.equal(await metricsMain([dir]), 0);
			assert.equal(await metricsMain([path.join(dir, 'missing')]), 1);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('harness turn and latency budgets', () => {
	const base: HarnessTask = {
		id: 'budget', title: 'budget', prompt: 'p', mode: 'ask',
		script: [{ text: 'one' }],
		judges: [],
	};

	it('passes inside the budget and fails over it', async () => {
		const ok = await runHarnessTask({ ...base, judges: [{ type: 'maxTurns', max: 1 }, { type: 'maxLatencyMs', max: 60_000 }] });
		assert.equal(ok.passed, true, JSON.stringify(ok.judges));
		const over = await runHarnessTask({
			...base,
			script: [{ toolCalls: [{ id: 'a', name: 'search', input: { query: 'x' } }] }, { toolCalls: [{ id: 'b', name: 'search', input: { query: 'y' } }] }, { text: 'done' }],
			judges: [{ type: 'maxTurns', max: 2 }],
		});
		assert.equal(over.passed, false);
		assert.match(over.judges[0]!.detail, /turns 3 > 2/);
	});

	it('fails a budget judge with no max', async () => {
		const result = await runHarnessTask({ ...base, judges: [{ type: 'maxTurns' }] });
		assert.equal(result.passed, false);
		assert.match(result.judges[0]!.detail, /needs max/);
	});
});
