import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
	CONTEXT_USAGE_FILE,
	ContextUsageTracker,
	appendContextUsageSample,
	contextUsageEnabled,
	contextUsageReportEnabled,
	contextUsageReportSection,
	formatContextUsage,
	parseSearchOutputHits,
	summarizeContextUsageLog,
	toolInputPaths,
} from '../src/code-index/context-usage.ts';
import { reportContextUsage } from '../src/code-index/context-usage-report.ts';
import { aggregateScores, builtinHarnessTasks, reportMarkdown, runHarness, runHarnessTask, type HarnessTask } from '../src/harness/index.ts';
import { main as metricsMain } from '../src/metrics-report.ts';
import { MemoryHost } from '../src/memory-host.ts';
import { runAgent } from '../src/runtime.ts';
import type { ModelProfile } from '../src/types.ts';
import { scriptModel } from '../src/harness/script-model.ts';

const profile: ModelProfile = { id: 'teenva-ai', vision: false, maxInputTokens: 128_000, maxOutputTokens: 16_000 };

describe('ContextUsageTracker (8.5.F1)', () => {
	it('reports read, edited and cited shares and the unused token share', () => {
		const tracker = new ContextUsageTracker({ workspaceRoot: '/repo' });
		tracker.recordRetrieval({
			queryId: 'q1',
			query: 'where is openDatabase',
			hits: [
				{ path: 'src/db.ts', tokens: 100 },
				{ path: 'src/boot.ts', tokens: 50 },
				{ path: 'src/noise.ts', tokens: 200 },
				{ path: 'src/more-noise.ts', tokens: 150 },
			],
			promptTokens: 1000,
		});
		tracker.recordToolCall('read_file', { filePath: '/repo/src/db.ts' });
		tracker.recordToolCall('replace_string_in_file', { filePath: 'src/db.ts', oldString: 'a', newString: 'b' });
		tracker.recordToolCall('run_in_terminal', { command: 'cat src/noise.ts' });
		tracker.recordFinalText('Changed `src/boot.ts` to use the new name.');

		const summary = tracker.summary();
		assert.equal(summary.retrievals, 1);
		assert.equal(summary.retrievedFiles, 4);
		assert.equal(summary.readShare, 0.25);
		assert.equal(summary.editedShare, 0.25);
		assert.equal(summary.citedShare, 0.25);
		assert.equal(summary.usedShare, 0.5);
		assert.equal(summary.retrievedTokens, 500);
		assert.equal(summary.unusedTokens, 350);
		assert.equal(summary.unusedTokenShare, 0.7);
		assert.equal(summary.perQuery[0].queryId, 'q1');
		assert.equal(summary.perQuery[0].promptShare, 0.5);
	});

	it('does not count a read that happened before the retrieval', () => {
		const tracker = new ContextUsageTracker();
		tracker.recordToolCall('read_files', { files: [{ path: 'src/a.ts' }] });
		tracker.recordRetrieval({ queryId: 'q', query: 'a', hits: [{ path: 'src/a.ts', tokens: 10 }] });
		assert.equal(tracker.summary().readShare, 0);
		assert.equal(tracker.summary().unusedTokenShare, 1);
		tracker.recordToolCall('read_files', { files: [{ path: 'src/a.ts' }] });
		assert.equal(tracker.summary().readShare, 1);
		assert.equal(tracker.summary().unusedTokenShare, 0);
	});

	it('matches apply_patch headers, a bare file name only when unique, and estimates tokens from text', () => {
		const tracker = new ContextUsageTracker();
		tracker.recordRetrieval({
			queryId: 'q',
			query: 'x',
			hits: [{ path: 'src/alpha.ts', text: 'x'.repeat(40) }, { path: 'src/beta.ts', text: 'y'.repeat(40) }, { path: 'lib/index.ts' }, { path: 'src/index.ts' }],
		});
		tracker.recordToolCall('apply_patch', { input: '*** Begin Patch\n*** Update File: src/alpha.ts\n@@\n-a\n+b\n*** End Patch' });
		tracker.recordFinalText('I looked at beta.ts and index.ts');
		const row = tracker.summary().perQuery[0];
		assert.equal(row.tokens, 20);
		assert.equal(row.edited, 1);
		// beta.ts is unique by name; index.ts is ambiguous between two retrieved files.
		assert.equal(row.cited, 1);
		assert.equal(row.unusedTokens, 0);
	});

	it('builds one backend usage body per retrieval', () => {
		const tracker = new ContextUsageTracker();
		tracker.recordRetrieval({ queryId: 'abc', query: 'q', hits: [{ path: 'a.ts' }, { path: 'b.ts' }, { path: 'a.ts' }] });
		tracker.recordRetrieval({ queryId: '', query: 'no id', hits: [{ path: 'c.ts' }] });
		tracker.recordToolCall('read_file', { path: 'b.ts' });
		assert.deepEqual(tracker.usageReports(), [{ query_id: 'abc', hits_total: 3, read: ['b.ts'], edited: [], cited: [] }]);
	});

	it('parses search output and tool input paths', () => {
		assert.deepEqual(parseSearchOutputHits('Search: lexical.\n/repo/src/a.ts:3: foo\nNo matches.\nsrc/b.py:10:  bar').map(hit => hit.path), ['/repo/src/a.ts', 'src/b.py']);
		assert.deepEqual(toolInputPaths({ files: [{ path: 'a.ts' }, { path: 'b.ts' }], content: 'src/zzz.ts' }), ['a.ts', 'b.ts']);
		assert.deepEqual(toolInputPaths('{"filePath":"x/y.ts"}'), ['x/y.ts']);
	});

	it('honours TEENVA_CONTEXT_USAGE and the report switch', () => {
		assert.equal(contextUsageEnabled({}), true);
		assert.equal(contextUsageEnabled({ TEENVA_CONTEXT_USAGE: '0' }), false);
		assert.equal(contextUsageReportEnabled({}), false);
		assert.equal(contextUsageReportEnabled({ TEENVA_CONTEXT_USAGE_REPORT: '1' }), true);
	});

	it('appends bounded JSONL lines, summarises them, and formats the metrics section', async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'ctx-usage-'));
		try {
			const tracker = new ContextUsageTracker();
			tracker.recordRetrieval({ queryId: 'q', query: 'x', hits: [{ path: 'a.ts', tokens: 10 }, { path: 'b.ts', tokens: 30 }] });
			tracker.recordToolCall('read_file', { path: 'a.ts' });
			await appendContextUsageSample(root, tracker.toRecord({ sessionId: 's1' }));
			await appendContextUsageSample(root, new ContextUsageTracker().toRecord()); // no retrievals: skipped
			const lines = readFileSync(path.join(root, CONTEXT_USAGE_FILE), 'utf8').trim().split('\n');
			assert.equal(lines.length, 1);
			const row = JSON.parse(lines[0]) as Record<string, unknown>;
			assert.equal(row.sessionId, 's1');
			assert.equal(row.readShare, 0.5);
			assert.equal(row.unusedTokenShare, 0.75);
			const summary = summarizeContextUsageLog(`${lines[0]}\nnot json\n`);
			assert.equal(summary.count, 1);
			assert.equal(summary.unusedTokenShare, 0.75);
			assert.match(formatContextUsage('x', summary), /unused retrieved tokens\s+75\.0%/);
			assert.match(await contextUsageReportSection(root), /retrieved files later read\s+50\.0%/);
			assert.equal(await contextUsageReportSection(path.join(root, 'missing')), '');
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe('runtime wiring of the context usage tracker', () => {
	const files = {
		'src/db.ts': 'export function openDatabase() { return 1; }\n',
		'src/boot.ts': "import { openDatabase } from './db';\nexport const boot = openDatabase();\n",
		'src/noise.ts': 'export const noise = "openDatabase";\n',
	};
	const script = [
		{ toolCalls: [{ id: 's', name: 'search', input: { query: 'openDatabase' } }] },
		{ toolCalls: [{ id: 'r', name: 'read_files', input: { files: [{ path: 'src/db.ts' }] } }] },
		{ text: 'openDatabase lives in src/db.ts' },
	];

	async function runWith(env?: string): Promise<MemoryHost> {
		const host = new MemoryHost('/repo');
		for (const [rel, content] of Object.entries(files)) {
			host.files.set(path.resolve('/repo', rel), content);
		}
		const before = process.env.TEENVA_CONTEXT_USAGE;
		if (env === undefined) {
			delete process.env.TEENVA_CONTEXT_USAGE;
		} else {
			process.env.TEENVA_CONTEXT_USAGE = env;
		}
		try {
			await runAgent({ profile, host, mode: 'ask', userMessage: 'Where is openDatabase?', model: scriptModel(script), backoff: async () => {}, harnessTools: true, approve: async () => false });
		} finally {
			if (before === undefined) {
				delete process.env.TEENVA_CONTEXT_USAGE;
			} else {
				process.env.TEENVA_CONTEXT_USAGE = before;
			}
		}
		return host;
	}

	it('writes one context-usage line when the agent searched and then read a hit', async () => {
		const host = await runWith();
		const text = host.files.get(path.resolve('/repo', CONTEXT_USAGE_FILE));
		assert.ok(text, 'context-usage.jsonl was written');
		const row = JSON.parse(text.trim().split('\n')[0]) as Record<string, number>;
		assert.equal(row.retrievals, 1);
		assert.equal(row.retrievedFiles, 3);
		assert.ok(Math.abs(row.readShare - 1 / 3) < 0.01);
		assert.ok(Math.abs(row.citedShare - 1 / 3) < 0.01);
		assert.ok(row.unusedTokenShare > 0 && row.unusedTokenShare < 1);
	});

	it('writes nothing when TEENVA_CONTEXT_USAGE=0', async () => {
		const host = await runWith('0');
		assert.equal(host.files.get(path.resolve('/repo', CONTEXT_USAGE_FILE)), undefined);
	});
});

describe('context judges (8.5.F2)', () => {
	const files = {
		'src/db.ts': 'export function openDatabase() { return 1; }\n',
		'src/boot.ts': 'export const boot = 1;\n',
		'src/a.ts': 'export const a = 1;\n',
		'src/b.ts': 'export const b = 1;\n',
		'src/c.ts': 'export const c = 1;\n',
	};
	const task = (script: HarnessTask['script'], judges: HarnessTask['judges']): HarnessTask => ({
		id: 'ctx',
		title: 'ctx',
		prompt: 'Where is openDatabase?',
		mode: 'ask',
		files,
		relevantFiles: ['src/db.ts'],
		script,
		judges,
	});
	const judges: HarnessTask['judges'] = [{ type: 'contextPrecision', minShare: 0.5 }, { type: 'contextRecall', minShare: 1 }];

	it('passes a precise agent', async () => {
		const result = await runHarnessTask(task([
			{ toolCalls: [{ id: 'r', name: 'read_files', input: { files: [{ path: 'src/db.ts' }] } }] },
			{ text: 'it is in src/db.ts' },
		], judges));
		assert.equal(result.passed, true, JSON.stringify(result.judges));
		assert.equal(result.contextPrecision, 1);
		assert.equal(result.contextRecall, 1);
	});

	it('fails a scattershot agent on precision but not recall', async () => {
		const result = await runHarnessTask(task([
			{ toolCalls: Object.keys(files).map((file, index) => ({ id: `r${index}`, name: 'read_files', input: { files: [{ path: file }] } })) },
			{ text: 'it is in src/db.ts' },
		], judges));
		assert.equal(result.passed, false);
		const precision = result.judges.find(judge => judge.type === 'contextPrecision');
		const recall = result.judges.find(judge => judge.type === 'contextRecall');
		assert.equal(precision?.passed, false);
		assert.match(precision?.detail ?? '', /20% < 50%.*not relevant: src\/boot\.ts/);
		assert.equal(recall?.passed, true);
		assert.equal(result.contextPrecision, 0.2);
	});

	it('fails recall when the relevant file was never retrieved or read', async () => {
		const result = await runHarnessTask(task([
			{ toolCalls: [{ id: 'r', name: 'read_files', input: { files: [{ path: 'src/a.ts' }] } }] },
			{ text: 'guess' },
		], judges));
		assert.equal(result.judges.find(judge => judge.type === 'contextRecall')?.passed, false);
		assert.match(result.judges.find(judge => judge.type === 'contextRecall')?.detail ?? '', /missed: src\/db\.ts/);
	});

	it('counts search hits as retrieved context', async () => {
		const result = await runHarnessTask(task([
			{ toolCalls: [{ id: 's', name: 'search', input: { query: 'openDatabase' } }] },
			{ text: 'src/db.ts' },
		], judges));
		assert.equal(result.contextRecall, 1);
		assert.equal(result.contextPrecision, 1);
	});

	it('fails a judge that has no relevant set', async () => {
		const result = await runHarnessTask({ ...task([{ text: 'x' }], [{ type: 'contextPrecision' }]), relevantFiles: undefined });
		assert.equal(result.passed, false);
		assert.match(result.judges[0].detail, /needs paths or task\.relevantFiles/);
	});

	it('aggregates the columns and prints them in the report, leaving other columns alone', async () => {
		const precise = await runHarnessTask(task([
			{ toolCalls: [{ id: 'r', name: 'read_files', input: { files: [{ path: 'src/db.ts' }] } }] },
			{ text: 'ok' },
		], judges));
		const scatter = await runHarnessTask(task([
			{ toolCalls: Object.keys(files).map((file, index) => ({ id: `r${index}`, name: 'read_files', input: { files: [{ path: file }] } })) },
			{ text: 'ok' },
		], judges));
		const card = aggregateScores([precise, scatter]);
		assert.ok(Math.abs((card.contextPrecision ?? 0) - 0.6) < 1e-9);
		assert.equal(card.contextRecall, 1);
		assert.equal(card.passRate, 0.5);
		assert.match(reportMarkdown(card), /Context precision \| 60\.0%/);
		assert.match(reportMarkdown(card), /Context recall \| 100\.0%/);
		const none = aggregateScores([await runHarnessTask({ ...task([{ text: 'x' }], [{ type: 'stopReason', reason: 'model_stop' }]), relevantFiles: undefined })]);
		assert.equal(none.contextPrecision, undefined);
		assert.doesNotMatch(reportMarkdown(none), /Context precision/);
	});

	it('keeps the built-in pack passing with relevant files on the read/edit tasks', async () => {
		const tasks = builtinHarnessTasks();
		assert.ok(tasks.filter(item => item.relevantFiles).length >= 4);
		const card = await runHarness({ tasks });
		for (const row of card.tasks) {
			assert.equal(row.passed, true, `${row.task.id}: ${JSON.stringify(row.judges.filter(judge => !judge.passed))}`);
		}
		assert.equal(card.contextRecall, 1);
		assert.equal(card.contextPrecision, 1);
	});
});

describe('reportContextUsage (backend, default off)', () => {
	const reports = [{ query_id: 'q1', hits_total: 4, read: ['a.ts'], edited: [], cited: ['b.ts'] }, { query_id: '', hits_total: 1, read: [], edited: [], cited: [] }];

	it('does nothing unless TEENVA_CONTEXT_USAGE_REPORT=1', async () => {
		const calls: string[] = [];
		const fetchImpl = (async (url: string) => { calls.push(url); return new Response('{"ok":true}', { status: 200 }); }) as unknown as typeof fetch;
		assert.equal(await reportContextUsage({ baseUrl: 'https://x.test/api/v1', apiKey: 'k', fetchImpl }, reports, {}), 0);
		assert.deepEqual(calls, []);
	});

	it('posts one body per query id with the usage fields', async () => {
		const calls: Array<{ url: string; body: Record<string, unknown>; auth: string | undefined }> = [];
		const fetchImpl = (async (url: string, init: RequestInit) => {
			calls.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown>, auth: (init.headers as Record<string, string>).Authorization });
			return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
		}) as unknown as typeof fetch;
		const sent = await reportContextUsage({ baseUrl: 'https://x.test/api/v1/', apiKey: 'test-key', fetchImpl }, reports, { TEENVA_CONTEXT_USAGE_REPORT: '1' });
		assert.equal(sent, 1);
		assert.equal(calls.length, 1);
		assert.equal(calls[0].url, 'https://x.test/api/v1/agent-tools/code-index/usage');
		assert.deepEqual(calls[0].body, { query_id: 'q1', hits_total: 4, read: ['a.ts'], edited: [], cited: ['b.ts'] });
		assert.equal(calls[0].auth, 'Bearer test-key');
	});

	it('swallows network errors and non-2xx answers', async () => {
		const boom = (async () => { throw new Error('down'); }) as unknown as typeof fetch;
		assert.equal(await reportContextUsage({ baseUrl: 'https://x.test', fetchImpl: boom }, reports, { TEENVA_CONTEXT_USAGE_REPORT: '1' }), 0);
		const bad = (async () => new Response('no', { status: 500 })) as unknown as typeof fetch;
		assert.equal(await reportContextUsage({ baseUrl: 'https://x.test', fetchImpl: bad }, reports, { TEENVA_CONTEXT_USAGE_REPORT: '1' }), 0);
		assert.equal(await reportContextUsage(undefined, reports, { TEENVA_CONTEXT_USAGE_REPORT: '1' }), 0);
	});
});

describe('npm run metrics prints the context usage section', () => {
	it('appends the section when .teenva/index/context-usage.jsonl exists', async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'ctx-metrics-'));
		const write = process.stdout.write.bind(process.stdout);
		let out = '';
		try {
			mkdirSync(path.join(root, '.teenva', 'sessions'), { recursive: true });
			writeFileSync(path.join(root, '.teenva', 'sessions', 'a.metrics.jsonl'), '{"round":1,"ttftMs":10,"decodeMs":20,"outsideMs":5,"inputTokens":10,"outputTokens":5}\n');
			const tracker = new ContextUsageTracker();
			tracker.recordRetrieval({ queryId: 'q', query: 'x', hits: [{ path: 'a.ts', tokens: 10 }] });
			await appendContextUsageSample(root, tracker.toRecord());
			process.stdout.write = ((chunk: string) => { out += String(chunk); return true; }) as typeof process.stdout.write;
			await metricsMain([path.join(root, '.teenva', 'sessions')]);
		} finally {
			process.stdout.write = write;
			rmSync(root, { recursive: true, force: true });
		}
		assert.match(out, /Context usage \(.*context-usage\.jsonl\): 1 sessions, 1 retrievals/);
		assert.match(out, /unused retrieved tokens\s+100\.0%/);
	});
});
