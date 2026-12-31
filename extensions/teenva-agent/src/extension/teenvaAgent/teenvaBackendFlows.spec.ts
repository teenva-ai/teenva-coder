/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdtemp, readFile, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { BackendBoost } from '../../../../../teenva-agent/src/backend-boost.ts';
import {
	ErrorFixTracker,
	OverviewCache,
	PlanSync,
	REQUIREMENTS_BLOCK_CAP,
	RequirementsPrePass,
	errorFingerprint,
	formatRequirementsBlock,
	formatResumeBlock,
	loadResumePlan,
	overviewNotes,
	planFromToolCall,
	shouldAnalyzeRequirements,
	type ToolObservation,
} from './teenvaBackendFlows';

interface Call { feature: string; path: string; body: Record<string, unknown> }

/** A `BackendBoost` that records its calls and answers from `answer(path, body)`. `undefined` = backend unavailable. */
function stubBoost(answer: (path: string, body: Record<string, unknown>) => unknown | Promise<unknown>, features = true): { boost: BackendBoost; calls: Call[] } {
	const calls: Call[] = [];
	const boost = {
		has: async () => features,
		reset: () => undefined,
		post: async (feature: string, requestPath: string, body: Record<string, unknown>) => {
			if (!features) {
				return undefined;
			}
			calls.push({ feature, path: requestPath, body });
			return answer(requestPath, body);
		},
	} as unknown as BackendBoost;
	return { boost, calls };
}

const TASK = 'Add a retry with exponential backoff to the payment webhook handler and cover it with tests';

describe('requirements pre-pass (4.1.B1)', () => {
	test('runs for a new, non-trivial task in agent mode only', () => {
		expect(shouldAnalyzeRequirements({ query: TASK }).run).toBe(true);
		expect(shouldAnalyzeRequirements({ query: TASK, modeName: 'Agent' }).run).toBe(true);
		expect(shouldAnalyzeRequirements({ query: TASK, modeName: 'Ask' })).toEqual({ run: false, reason: 'ask-mode' });
		expect(shouldAnalyzeRequirements({ query: TASK, isContinuation: true }).reason).toBe('continuation');
		expect(shouldAnalyzeRequirements({ query: 'ok continue' }).reason).toBe('short');
		expect(shouldAnalyzeRequirements({ query: 'fix the failing test please' }).reason).toBe('short');
		expect(shouldAnalyzeRequirements({ query: 'How does the session middleware decide when a cookie has expired in this project?' }).reason).toBe('question');
		expect(shouldAnalyzeRequirements({ query: 'Could you add rate limiting to the login endpoint and write a test for it?' }).run).toBe(true);
		expect(shouldAnalyzeRequirements({ query: '/review the whole of the current branch against main for regressions' }).reason).toBe('slash-command');
		expect(shouldAnalyzeRequirements({ query: undefined }).reason).toBe('empty');
	});

	test('the block is compact, capped at 1,200 characters, redacted, and says when to ask', () => {
		const block = formatRequirementsBlock({
			goal: 'Retry webhooks. api_key=sk-live-123456 must not leak',
			acceptance_criteria: Array.from({ length: 12 }, (_, index) => `Criterion ${index} ${'x'.repeat(200)}`),
			open_questions: ['Which status codes are retryable? token: abcdef', 'Max attempts?', 'Backoff cap?', 'Jitter?', 'Dead letter?'],
			risks: ['Duplicate delivery', 'Thundering herd', 'Unbounded queue', 'Clock skew'],
		});
		expect(block.length).toBeLessThanOrEqual(REQUIREMENTS_BLOCK_CAP);
		expect(block).toContain('# Requirements the server extracted');
		expect(block).toContain('Goal:');
		expect(block).toContain('Acceptance criteria:');
		expect(block).toContain('Open questions:');
		expect(block).not.toContain('ask_user');
		expect(block).toContain('Look for the answers to open questions in the workspace first.');
		expect(block).not.toContain('sk-live-123456');
		expect(block).not.toContain('abcdef');
		expect(block).toContain('api_key=[redacted]');
	});

	test('nothing usable gives an empty block', () => {
		expect(formatRequirementsBlock(undefined)).toBe('');
		expect(formatRequirementsBlock({ goal: '', acceptance_criteria: [], open_questions: [] })).toBe('');
		expect(formatRequirementsBlock({ acceptance_criteria: 'nope' } as never)).toBe('');
	});

	test('backend on: the server gets a redacted task and the block comes back', async () => {
		const { boost, calls } = stubBoost(() => ({ goal: 'Add retries', acceptance_criteria: ['Retries 3 times'], open_questions: [], risks: [] }));
		const block = await new RequirementsPrePass().run(boost, 'k', `${TASK}. password=hunter2hunter2`, 'Stack: TypeScript');
		expect(block).toContain('Goal: Add retries');
		expect(calls).toHaveLength(1);
		expect(calls[0].path).toBe('/agent-tools/requirements');
		expect(JSON.stringify(calls[0].body)).not.toContain('hunter2');
		expect(String(calls[0].body.task)).toContain('password=[redacted]');
		expect(calls[0].body.repo_summary).toBe('Stack: TypeScript');
	});

	test('backend returns undefined: nothing is injected', async () => {
		const { boost } = stubBoost(() => undefined);
		expect(await new RequirementsPrePass().run(boost, 'k', TASK, undefined)).toBe('');
	});

	test('a slow backend is skipped after the timeout, the turn is not held, and a later round finds the block ready', async () => {
		let release: (value: unknown) => void = () => undefined;
		const { boost, calls } = stubBoost(() => new Promise(resolve => { release = resolve; }));
		const prePass = new RequirementsPrePass();
		const started = Date.now();
		const first = await prePass.run(boost, 'k', TASK, undefined, 60);
		expect(first).toBe('');
		expect(Date.now() - started).toBeLessThan(1_000);
		release({ goal: 'Late goal', acceptance_criteria: ['A'], open_questions: [] });
		await new Promise(resolve => setTimeout(resolve, 20));
		expect(await prePass.run(boost, 'k', TASK, undefined, 60)).toContain('Late goal');
		expect(calls).toHaveLength(1);
	});
});

describe('plan persistence and resume (4.3.B2)', () => {
	let root: string;
	beforeEach(async () => {
		root = await mkdtemp(path.join(tmpdir(), 'teenva-plan-'));
	});
	afterEach(async () => {
		vi.useRealTimers();
		await rm(root, { recursive: true, force: true });
	});

	const todoCall = (items: Array<{ id: number; title: string; status: string }>) => JSON.stringify({ todoList: items });

	test('a todo list or present_plan call becomes a plan; other calls do not', () => {
		const plan = planFromToolCall('manage_todo_list', todoCall([
			{ id: 1, title: 'Add retry helper', status: 'completed' },
			{ id: 2, title: 'Wire it into the handler', status: 'in-progress' },
			{ id: 3, title: 'Write tests', status: 'not-started' },
		]));
		expect(plan?.steps.map(step => step.status)).toEqual(['done', 'in_progress', 'pending']);
		expect(plan?.title).toContain('Add retry helper');
		const presented = planFromToolCall('present_plan', JSON.stringify({ plan: '1. Read the handler\n2. Add backoff\n- [ ] Test it' }));
		expect(presented?.steps).toHaveLength(3);
		expect(planFromToolCall('read_file', '{"path":"a.ts"}')).toBeUndefined();
		expect(planFromToolCall('manage_todo_list', 'not json')).toBeUndefined();
	});

	test('saves are debounced into one, redacted, keyed by repo id, and mirrored to .teenva/plan.json', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const { boost, calls } = stubBoost(path_ => path_.endsWith('/plans/save') ? { plan_id: 'p1', revision: 1 } : undefined);
		const sync = new PlanSync({ boost: () => boost, debounceMs: 2_000 });
		const plan = (status: string) => planFromToolCall('manage_todo_list', todoCall([{ id: 1, title: 'Set token=abcdef12345 in config', status }, { id: 2, title: 'Write tests', status: 'not-started' }]))!;
		sync.note(root, 'repo1', plan('not-started'));
		await vi.advanceTimersByTimeAsync(1_000);
		sync.note(root, 'repo1', plan('in-progress'));
		await vi.advanceTimersByTimeAsync(1_000);
		sync.note(root, 'repo1', plan('completed'));
		await vi.advanceTimersByTimeAsync(1_999);
		expect(calls).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(10);
		vi.useRealTimers();
		await vi.waitFor(() => expect(calls).toHaveLength(1));
		expect(calls[0].path).toBe('/agent-tools/plans/save');
		expect(calls[0].body.repo_id).toBe('repo1');
		expect(JSON.stringify(calls[0].body)).not.toContain('abcdef12345');
		expect((calls[0].body.steps as Array<{ status: string }>)[0].status).toBe('done');
		const local = JSON.parse(await readFile(path.join(root, '.teenva', 'plan.json'), 'utf8')) as { plan_id?: string; steps: unknown[] };
		await vi.waitFor(async () => expect(JSON.parse(await readFile(path.join(root, '.teenva', 'plan.json'), 'utf8')).plan_id).toBe('p1'));
		expect(local.steps).toHaveLength(2);
		// The same plan again is not sent again; the next revision reuses the plan id.
		sync.note(root, 'repo1', plan('completed'));
		await sync.flush(root);
		expect(calls).toHaveLength(1);
		sync.note(root, 'repo1', planFromToolCall('manage_todo_list', todoCall([{ id: 1, title: 'Only step', status: 'in-progress' }]))!);
		await sync.flush(root);
		expect(calls).toHaveLength(2);
		expect(calls[1].body.plan_id).toBe('p1');
	});

	test('signed out or backend off: the plan still lands in .teenva/plan.json (L0)', async () => {
		const { boost, calls } = stubBoost(() => undefined, false);
		const sync = new PlanSync({ boost: () => boost });
		sync.note(root, 'repo1', planFromToolCall('manage_todo_list', todoCall([{ id: 1, title: 'Do it', status: 'in-progress' }]))!);
		await sync.flush();
		expect(calls).toHaveLength(0);
		const local = JSON.parse(await readFile(path.join(root, '.teenva', 'plan.json'), 'utf8')) as { steps: Array<{ status: string }> };
		expect(local.steps[0].status).toBe('in_progress');
	});

	test('resume block: offline from the local file, with open steps, asking the model to confirm first', async () => {
		const { boost } = stubBoost(() => undefined, false);
		expect(await loadResumePlan(root, 'repo1', boost)).toBeUndefined();
		await mkdir(path.join(root, '.teenva'), { recursive: true });
		await writeFile(path.join(root, '.teenva', 'plan.json'), JSON.stringify({
			version: 1, title: 'Plan: retries', updated_at: 5_000,
			steps: [{ id: '1', text: 'Add helper', status: 'done' }, { id: '2', text: 'Wire handler', status: 'in_progress' }, { id: '3', text: 'Tests', status: 'pending' }],
		}));
		const plan = await loadResumePlan(root, 'repo1', boost);
		const block = formatResumeBlock(plan);
		expect(block).toContain('# Unfinished plan from a previous session');
		expect(block).toContain('[in progress] Wire handler');
		expect(block).toContain('[done] Add helper');
		expect(block).toContain('confirm with the user');
		expect(block.length).toBeLessThanOrEqual(1_400);
	});

	test('resume block: the newer plan wins and a finished plan gives nothing', async () => {
		await mkdir(path.join(root, '.teenva'), { recursive: true });
		await writeFile(path.join(root, '.teenva', 'plan.json'), JSON.stringify({ version: 1, title: 'Old local', updated_at: 1_000, steps: [{ id: '1', text: 'Local step', status: 'pending' }] }));
		const newer = stubBoost(() => ({ plan: { plan_id: 'srv', revision: 3, title: 'Server plan', updated_at: 2_000_000_000, steps: [{ id: '1', text: 'Server step', status: 'pending' }] } }));
		const plan = await loadResumePlan(root, 'repo1', newer.boost);
		expect(plan?.plan_id).toBe('srv');
		expect(formatResumeBlock(plan)).toContain('Server step');
		expect(newer.calls[0].path).toBe('/agent-tools/plans/get');
		const finished = stubBoost(() => ({ plan: { plan_id: 'srv', revision: 4, title: 'Done', updated_at: 2_000_000_100, steps: [{ id: '1', text: 'x', status: 'done' }] } }));
		expect((await loadResumePlan(root, 'repo1', finished.boost))?.title).toBe('Old local');
		expect(formatResumeBlock({ title: 't', steps: [{ id: '1', text: 'x', status: 'done' }], updatedAt: 0 })).toBe('');
	});

	test('a slow backend does not hold up session start; the local plan is used', async () => {
		await mkdir(path.join(root, '.teenva'), { recursive: true });
		await writeFile(path.join(root, '.teenva', 'plan.json'), JSON.stringify({ version: 1, title: 'Local', updated_at: 1, steps: [{ id: '1', text: 'Local step', status: 'pending' }] }));
		const { boost } = stubBoost(() => new Promise(() => undefined));
		const started = Date.now();
		const plan = await loadResumePlan(root, 'repo1', boost, 50);
		expect(plan?.title).toBe('Local');
		expect(Date.now() - started).toBeLessThan(1_000);
	});

	test('leftover steps stay out of resume unless the user asks to continue', async () => {
		await mkdir(path.join(root, '.teenva'), { recursive: true });
		await writeFile(path.join(root, '.teenva', 'plan.json'), JSON.stringify({
			version: 1, title: 'Plan: report', updated_at: 5_000,
			steps: [{ id: '1', text: 'Write the summary', status: 'leftover' }],
		}));
		const { boost } = stubBoost(() => undefined, false);
		expect(await loadResumePlan(root, 'repo1', boost)).toBeUndefined();
		const resumed = await loadResumePlan(root, 'repo1', boost, 50, 'please continue');
		expect(resumed?.steps[0].status).toBe('pending');
		expect(formatResumeBlock(resumed)).toContain('Write the summary');
	});
});

describe('project overview (4.2.B2)', () => {
	const overview = {
		exists: true,
		modules: [{ name: 'api', file_count: 20, languages: { ts: 20 } }],
		entrypoints: ['src/main.ts'],
		hubs: [],
		stack: ['TypeScript', 'Svelte'],
		summary: 'A web app with an API and a UI. secret=topsecretvalue1',
		summary_status: 'ready',
		updated_at: 1,
	};

	test('is fetched once per workspace per hour, and again after the hour', async () => {
		let now = 1_000_000;
		const { boost, calls } = stubBoost(() => overview);
		const cache = new OverviewCache(() => now);
		expect((await cache.get(boost, '/w', 'r1'))?.stack).toEqual(['TypeScript', 'Svelte']);
		await cache.get(boost, '/w', 'r1');
		await cache.get(boost, '/w', 'r1');
		expect(calls).toHaveLength(1);
		await cache.get(boost, '/other', 'r2');
		expect(calls).toHaveLength(2);
		now += 59 * 60_000;
		await cache.get(boost, '/w', 'r1');
		expect(calls).toHaveLength(2);
		now += 2 * 60_000;
		await cache.get(boost, '/w', 'r1');
		expect(calls).toHaveLength(3);
	});

	test('a failed or empty answer is retried after five minutes, not every call', async () => {
		let now = 0;
		const { boost, calls } = stubBoost(() => undefined);
		const cache = new OverviewCache(() => now);
		expect(await cache.get(boost, '/w', 'r1')).toBeUndefined();
		expect(await cache.get(boost, '/w', 'r1')).toBeUndefined();
		expect(calls).toHaveLength(1);
		now += 6 * 60_000;
		await cache.get(boost, '/w', 'r1');
		expect(calls).toHaveLength(2);
	});

	test('a slow first fetch is not waited for and reports when it lands', async () => {
		let release: (value: unknown) => void = () => undefined;
		const { boost } = stubBoost(() => new Promise(resolve => { release = resolve; }));
		const cache = new OverviewCache();
		const onLate = vi.fn();
		expect(await cache.get(boost, '/w', 'r1', 30, onLate)).toBeUndefined();
		release(overview);
		await vi.waitFor(() => expect(onLate).toHaveBeenCalledTimes(1));
		expect((await cache.get(boost, '/w', 'r1'))?.stack).toContain('Svelte');
	});

	test('notes fill the stack and the summary but never duplicate what the local graph has', () => {
		const withGraph = overviewNotes(overview as never, { hasGraph: true, hasSummary: true });
		expect(withGraph).toEqual(['Stack (from the Teenva backend): TypeScript, Svelte']);
		const noSummary = overviewNotes(overview as never, { hasGraph: true, hasSummary: false });
		expect(noSummary).toHaveLength(2);
		expect(noSummary.join('\n')).not.toContain('topsecretvalue1');
		const noGraph = overviewNotes(overview as never, { hasGraph: false, hasSummary: false });
		expect(noGraph.join('\n')).toContain('Entrypoints: src/main.ts');
		expect(noGraph.join('\n')).toContain('api/ (20 files)');
		expect(overviewNotes({ ...overview, exists: false } as never, { hasGraph: false, hasSummary: false })).toEqual([]);
		expect(overviewNotes(undefined, { hasGraph: false, hasSummary: false })).toEqual([]);
	});
});

describe('known fixes for recurring errors (4.8.B2)', () => {
	const run = (command: string, text: string, failed = true): ToolObservation => ({ name: 'run_in_terminal', arguments: JSON.stringify({ command }), text, failed });
	const edit = (file: string): ToolObservation => ({ name: 'replace_string_in_file', arguments: JSON.stringify({ filePath: file, oldString: 'a', newString: 'b' }), text: 'ok', failed: false });
	const tsError = (file: string, line: number, name: string) => `${file}(${line},5): error TS2304: Cannot find name '${name}'.\nExit code: 2`;

	test('fingerprints ignore paths, line numbers and quoted names', () => {
		expect(errorFingerprint(tsError('src/a.ts', 3, 'foo'))).toBe(errorFingerprint(tsError('src/deep/b.ts', 99, 'bar')));
		expect(errorFingerprint(tsError('src/a.ts', 3, 'foo'))).not.toBe(errorFingerprint('src/a.ts(3,5): error TS2322: Type string is not assignable to type number.'));
	});

	test('the second similar failure gets one hint from the backend; a third gets none', async () => {
		const { boost, calls } = stubBoost(() => ({ matches: [{ signature: 's', title: 'Missing import', cause: 'c', fix: 'Import the symbol or install its types.', source: 'kb', score: 0.9 }] }));
		const tracker = new ErrorFixTracker({ boost: () => boost, local: () => () => 'local text' });
		expect(await tracker.observe(run('npx tsc --noEmit', tsError('src/a.ts', 3, 'foo')))).toBeUndefined();
		const hint = await tracker.observe(run('npx tsc --noEmit', tsError('src/b.ts', 9, 'bar')));
		expect(hint).toContain('Known fix (Teenva): Missing import: Import the symbol');
		expect(await tracker.observe(run('npx tsc --noEmit', tsError('src/c.ts', 1, 'baz')))).toBeUndefined();
		expect(await tracker.observe(run('npx tsc --noEmit', tsError('src/d.ts', 2, 'qux')))).toBeUndefined();
		expect(calls.filter(call => call.path.endsWith('/lookup'))).toHaveLength(1);
		expect(calls[0].body.tool).toBe('npx');
	});

	test('different errors do not add up, and a pass in between does not hide a repeat', async () => {
		const { boost, calls } = stubBoost(() => ({ matches: [] }));
		const tracker = new ErrorFixTracker({ boost: () => boost, local: () => () => 'Check the import path.' });
		await tracker.observe(run('npm test', 'Error: ENOENT: no such file or directory'));
		expect(await tracker.observe(run('npm test', 'Error: connection refused'))).toBeUndefined();
		expect(calls).toHaveLength(0);
		const hint = await tracker.observe(run('npm test', 'Error: connection refused'));
		expect(hint).toContain('Known fix: Check the import path.');
	});

	test('backend off or down: the local guidance is the hint (L0)', async () => {
		const { boost } = stubBoost(() => undefined, false);
		const tracker = new ErrorFixTracker({ boost: () => boost, local: () => () => 'Run npm install first.' });
		await tracker.observe(run('npm test', 'Error: Cannot find module "left-pad"'));
		const hint = await tracker.observe(run('npm test', 'Error: Cannot find module "right-pad"'));
		expect(hint).toBe('Known fix: Run npm install first. Use it only if it matches this error.');
	});

	test('nothing known anywhere: no hint, no noise', async () => {
		const { boost } = stubBoost(() => undefined, false);
		const tracker = new ErrorFixTracker({ boost: () => boost });
		await tracker.observe(run('make', 'make: *** Error 1'));
		expect(await tracker.observe(run('make', 'make: *** Error 1'))).toBeUndefined();
	});

	test('a slow lookup is cut off and the local hint is used', async () => {
		const { boost } = stubBoost(() => new Promise(() => undefined));
		const tracker = new ErrorFixTracker({ boost: () => boost, local: () => () => 'Local fix', lookupMs: 40 });
		await tracker.observe(run('pytest', 'Traceback (most recent call last):\nImportError: no module named x'));
		const started = Date.now();
		const hint = await tracker.observe(run('pytest', 'Traceback (most recent call last):\nImportError: no module named x'));
		expect(hint).toContain('Local fix');
		expect(Date.now() - started).toBeLessThan(1_000);
	});

	test('the lookup sends only a redacted sample of the error', async () => {
		const { boost, calls } = stubBoost(() => ({ matches: [] }));
		const tracker = new ErrorFixTracker({ boost: () => boost });
		const failure = 'Error: auth failed with api_key=sk-secret-123456';
		await tracker.observe(run('node app.js', failure));
		await tracker.observe(run('node app.js', failure));
		expect(JSON.stringify(calls)).not.toContain('sk-secret-123456');
	});

	test('a failure fixed by an edit and verified is reported once, with a one-sentence redacted summary', async () => {
		const { boost, calls } = stubBoost(path_ => path_.endsWith('/report') ? { stored: true } : { matches: [] });
		const tracker = new ErrorFixTracker({ boost: () => boost });
		await tracker.observe(run('npm test', 'FAIL src/a.test.ts\nError: expected 1 to be 2 token=abc123456'));
		await tracker.observe(edit('/w/src/a.ts'));
		await tracker.observe(run('npm test', 'Tests 3 passed', false));
		await vi.waitFor(() => expect(calls.filter(call => call.path.endsWith('/report'))).toHaveLength(1));
		const report = calls.find(call => call.path.endsWith('/report'))!;
		expect(report.body.verified).toBe(true);
		expect(String(report.body.fix_summary)).toContain('a.ts');
		expect(String(report.body.fix_summary)).toContain('`npm test`');
		expect(JSON.stringify(report.body)).not.toContain('abc123456');
		await tracker.observe(run('npm test', 'Tests 3 passed', false));
		expect(calls.filter(call => call.path.endsWith('/report'))).toHaveLength(1);
	});

	test('a pass without any edit in between is not reported, and signed out never reports', async () => {
		const flaky = stubBoost(() => ({ stored: true }));
		const one = new ErrorFixTracker({ boost: () => flaky.boost });
		await one.observe(run('npm test', 'Error: flaky timeout'));
		await one.observe(run('npm test', 'ok', false));
		await new Promise(resolve => setTimeout(resolve, 10));
		expect(flaky.calls).toHaveLength(0);

		const out = stubBoost(() => ({ stored: true }), false);
		const two = new ErrorFixTracker({ boost: () => out.boost });
		await two.observe(run('npm test', 'Error: broken thing'));
		await two.observe(edit('/w/a.ts'));
		await two.observe(run('npm test', 'ok', false));
		await new Promise(resolve => setTimeout(resolve, 10));
		expect(out.calls).toHaveLength(0);
	});
});
