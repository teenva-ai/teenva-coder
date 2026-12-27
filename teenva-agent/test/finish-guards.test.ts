import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FinishGuard } from '../src/finish-guard.ts';
import { REVIEW_CHECKLIST_TEXT, REVIEW_MIN_CHANGED_LINES, REVIEW_MIN_FILES, needsReview, reviewNudge, setFinishReviewBackendProvider, type FinishReviewBackend } from '../src/finish-review.ts';
import { MAX_PLAN_REJECTIONS, PlanQualityGate, validatePlan } from '../src/plan-guard.ts';
import { extractChecklist, isQuestionOnly, itemCovered, requirementsNudge, taskNeedsRequirements } from '../src/requirements-check.ts';
import { MemoryHost } from '../src/memory-host.ts';
import { runAgent } from '../src/runtime.ts';
import { scriptModel } from '../src/harness/script-model.ts';
import { changedExportedSymbols, VerificationTracker } from '../src/verification.ts';
import type { ModelResponse, RunOptions } from '../src/types.ts';

const LONG_PROMPT = 'Add a retry option to the http client, wire it into the config loader, and document the new setting in the readme file';

describe('requirements check (4.1.F2)', () => {
	it('leaves questions, tiny edits and no-change turns alone', () => {
		assert.equal(isQuestionOnly('How does the loader work?'), true);
		assert.equal(isQuestionOnly('Explain the retry flow'), true);
		assert.equal(isQuestionOnly('Fix the retry flow'), false);
		assert.equal(taskNeedsRequirements('Fix a typo in the readme', 1), false);
		assert.equal(taskNeedsRequirements(LONG_PROMPT, 0), false, 'nothing changed');
		assert.equal(taskNeedsRequirements('How should I add retries to the client and what are the tradeoffs of doing it in the loader or elsewhere?', 3), false);
		assert.equal(requirementsNudge({ prompt: 'Fix a typo in the readme', changedFiles: 1 }), undefined);
	});

	it('asks nothing when a non-trivial change has no checklist and no todos', () => {
		assert.equal(taskNeedsRequirements(LONG_PROMPT, 1), true);
		assert.equal(requirementsNudge({ prompt: LONG_PROMPT, changedFiles: 2, assistantTexts: ['working on it'], finalText: 'done' }), undefined);
	});

	it('finds a checklist in markdown tasks, under a Requirements heading, or in the todo list', () => {
		assert.equal(extractChecklist('Plan:\n- [ ] add retry option\n- [x] wire config\n').length, 2);
		assert.equal(extractChecklist('## Requirements\n1. add the retry option\n2. wire it into the config loader\n\nGo.').length, 2);
		assert.equal(extractChecklist('- one\n- two').length, 0, 'a bare list is not a checklist');
		const items = [{ content: 'add retry option', status: 'done' }, { content: 'update readme docs', status: 'pending' }];
		assert.match(requirementsNudge({ prompt: LONG_PROMPT, changedFiles: 2, todos: items, finalText: 'Added retry.' }) ?? '', /update readme docs/);
	});

	it('reports unaddressed items and accepts a final answer that maps to the list', () => {
		const texts = ['Requirements:\n- [ ] add retry option to http client\n- [ ] document the setting in the readme'];
		const open = requirementsNudge({ prompt: LONG_PROMPT, changedFiles: 2, assistantTexts: texts, finalText: 'Added the retry option to the http client.' });
		assert.match(open ?? '', /document the setting/);
		assert.doesNotMatch(open ?? '', /retry option to http/);
		assert.equal(requirementsNudge({ prompt: LONG_PROMPT, changedFiles: 2, assistantTexts: texts, finalText: 'Added the retry option to the http client and documented the setting in the readme.' }), undefined);
		assert.equal(itemCovered({ text: 'anything', done: true }, ''), true);
	});

	it('FinishGuard asks only once', () => {
		const guard = new FinishGuard();
		const input = { prompt: LONG_PROMPT, changedFiles: 2, assistantTexts: ['- [ ] add retry option\n- [ ] update readme docs'], finalText: 'done' };
		assert.ok(guard.requirements(input));
		assert.equal(guard.requirements(input), undefined);
	});
});

describe('review before finishing (4.7.F2)', () => {
	const stats = { files: REVIEW_MIN_FILES };

	it('applies the file and line thresholds', () => {
		assert.equal(needsReview({ files: REVIEW_MIN_FILES - 1 }), false);
		assert.equal(needsReview({ files: 1, changedLines: REVIEW_MIN_CHANGED_LINES - 1 }), false);
		assert.equal(needsReview({ files: REVIEW_MIN_FILES }), true);
		assert.equal(needsReview({ files: 1, changedLines: REVIEW_MIN_CHANGED_LINES }), true);
	});

	it('L0: tells the agent to run the review subagent or follow the checklist, with no backend', async () => {
		setFinishReviewBackendProvider(undefined);
		const nudge = await reviewNudge({ ...stats });
		assert.match(nudge ?? '', /review subagent/);
		assert.ok((nudge ?? '').includes(REVIEW_CHECKLIST_TEXT.slice(0, 40)));
		assert.match(nudge ?? '', /COR: .*\n- ERR: /);
		assert.equal(await reviewNudge({ files: 1 }), undefined);
	});

	function backend(replies: Record<string, unknown>, bodies: unknown[] = []): FinishReviewBackend {
		return {
			has: async () => true,
			post: async (feature: string, _path: string, body: unknown) => {
				bodies.push(body);
				return replies[feature] as never;
			},
		} as FinishReviewBackend;
	}

	it('L1: puts high and medium findings in the nudge and redacts the diff first', async () => {
		const bodies: Array<{ diff: string }> = [];
		const nudge = await reviewNudge({
			...stats,
			diff: '+const api_key = "sk-live-12345";\n+call()',
			backend: backend({
				review: { findings: [{ severity: 'high', file: 'a.ts', line: 3, category: 'bug', finding: 'null deref' }, { severity: 'low', file: 'b.ts', line: 1, category: 'style', finding: 'naming' }], summary: '', rubric_version: '1' },
				security_scan: { findings: [{ severity: 'medium', cwe: 'CWE-798', owasp: 'A07', file: 'a.ts', line: 1, rule: 'secret', finding: 'hardcoded key' }], scanned_lines: 2, rules_version: '1' },
			}, bodies),
		});
		assert.match(nudge ?? '', /null deref/);
		assert.match(nudge ?? '', /hardcoded key/);
		assert.doesNotMatch(nudge ?? '', /naming/);
		assert.equal(bodies.length, 2);
		for (const body of bodies) {
			assert.doesNotMatch(body.diff, /sk-live-12345/);
		}
	});

	it('L1: a clean backend review needs no nudge, and a failing backend falls back to L0', async () => {
		const clean = await reviewNudge({ ...stats, diff: '+x', backend: backend({ review: { findings: [], summary: 'ok', rubric_version: '1' }, security_scan: { findings: [], scanned_lines: 1, rules_version: '1' } }) });
		assert.equal(clean, undefined);
		const failing = await reviewNudge({ ...stats, diff: '+x', backend: backend({}) });
		assert.match(failing ?? '', /review subagent/);
		const throwing = await reviewNudge({ ...stats, diff: '+x', backend: { has: async () => { throw new Error('down'); }, post: async () => { throw new Error('down'); } } as unknown as FinishReviewBackend });
		assert.match(throwing ?? '', /review subagent/);
	});

	it('uses the registered provider when none is passed in, and FinishGuard nudges once', async () => {
		setFinishReviewBackendProvider(() => backend({ review: { findings: [{ severity: 'medium', file: 'a.ts', line: 1, category: 'bug', finding: 'off by one' }], summary: '', rubric_version: '1' } }));
		try {
			const guard = new FinishGuard();
			const input = { changedFiles: 3, diff: async () => '+a' };
			assert.match(await guard.review(input) ?? '', /off by one/);
			assert.equal(await guard.review(input), undefined);
		} finally {
			setFinishReviewBackendProvider(undefined);
		}
	});
});

describe('plan quality (4.3.F2)', () => {
	const GOOD = `1. Add retry option in src/http/client.ts
2. Read it in src/config/loader.ts
3. Document it in docs/http.md
4. Verify with npm test and tsc
Risks: a bad default could change the timeout for every caller.`;

	it('accepts a complete plan and a trivial one-file plan', () => {
		assert.deepEqual(validatePlan(GOOD).problems, []);
		const trivial = validatePlan('1. Fix the typo in README.md\n2. Re-read the file');
		assert.equal(trivial.trivial, true);
		assert.deepEqual(trivial.problems, []);
		assert.deepEqual(validatePlan('Fix the typo in src/a.ts line 3').problems, []);
	});

	it('flags a multi-file plan with no files, verification or risks, and big, empty or duplicate steps', () => {
		const thin = validatePlan('1. Change the client\n2. Update the loader\n3. Update the docs\n4. Clean up');
		assert.equal(thin.trivial, false);
		assert.match(thin.problems.join('\n'), /No file is named/);
		assert.match(thin.problems.join('\n'), /no verification/);
		const noRisk = validatePlan('1. Edit src/a.ts\n2. Edit src/b.ts\n3. Run npm test\n4. Tidy up code paths');
		assert.match(noRisk.problems.join('\n'), /no risks/);
		const bad = validatePlan(`1. Edit src/a.ts\n2. Edit src/a.ts\n3. TBD\n4. ${'x'.repeat(400)} src/b.ts\n5. Run tests\nRisks: none`);
		const text = bad.problems.join('\n');
		assert.match(text, /Duplicate step/);
		assert.match(text, /empty or too vague/);
		assert.match(text, /too big/);
		assert.match(validatePlan('').problems.join(''), /empty/);
	});

	it('sends the plan back twice, then accepts it with a warning', () => {
		const gate = new PlanQualityGate();
		const thin = '1. Change the client\n2. Update the loader\n3. Update the docs\n4. Clean up';
		for (let i = 1; i <= MAX_PLAN_REJECTIONS; i++) {
			const verdict = gate.review(thin);
			assert.equal(verdict.accept, false);
			assert.match(verdict.message ?? '', new RegExp(`${i}/${MAX_PLAN_REJECTIONS}`));
		}
		const last = gate.review(thin);
		assert.equal(last.accept, true);
		assert.ok((last.warnings ?? []).length > 0);
		assert.equal(new PlanQualityGate().review(GOOD).accept, true);
	});
});

describe('read before edit and usages before a signature change (4.2.F2)', () => {
	it('finds exported symbols whose signature changed or that were renamed', () => {
		assert.deepEqual(changedExportedSymbols('export function load(a: string): number {', 'export function load(a: string, b: number): number {'), ['load']);
		assert.deepEqual(changedExportedSymbols('export function load(a: string) {', 'export function read(a: string) {'), ['load']);
		assert.deepEqual(changedExportedSymbols('export function load(a: string) {\n  return 1;', 'export function load(a: string) {\n  return 2;'), []);
		assert.deepEqual(changedExportedSymbols('export const X = 1;', 'export const X = 2;'), []);
		assert.deepEqual(changedExportedSymbols('def load(a):\n    pass', 'def load(a, b):\n    pass'), ['load']);
		assert.deepEqual(changedExportedSymbols('function local(a) {', 'function local(a, b) {'), [], 'not exported');
	});

	const read = (tracker: VerificationTracker) => tracker.afterTool('read_file', { filePath: '/w/a.ts' }, 'code', false);
	const rename = { filePath: '/w/a.ts', oldString: 'export function load(a: string) {', newString: 'export function load(a: string, b: number) {' };

	it('blocks once, names the tool, then lets the edit through', () => {
		const tracker = new VerificationTracker();
		read(tracker);
		const first = tracker.beforeTool('replace_string_in_file', rename) ?? '';
		assert.match(first, /signature of exported `load`/);
		assert.match(first, /vscode_listCodeUsages or grep_search/);
		assert.equal(tracker.beforeTool('replace_string_in_file', rename), undefined, 'no deadlock');
	});

	it('does not block when usages were looked up, by a search tool or the shell', () => {
		const viaTool = new VerificationTracker();
		read(viaTool);
		viaTool.afterTool('grep_search', { query: 'load(' }, 'hits', false);
		assert.equal(viaTool.beforeTool('replace_string_in_file', rename), undefined);
		const viaShell = new VerificationTracker();
		read(viaShell);
		viaShell.afterTool('run_in_terminal', { command: 'rg -n "\\bload\\b" src' }, 'hits\nExit code: 0', false);
		assert.equal(viaShell.beforeTool('replace_string_in_file', rename), undefined);
	});

	it('can be switched off, and a failed search does not count', () => {
		const off = new VerificationTracker({ referencesBeforeChange: false });
		read(off);
		assert.equal(off.beforeTool('replace_string_in_file', rename), undefined);
		const failed = new VerificationTracker();
		read(failed);
		failed.afterTool('grep_search', { query: 'load' }, 'error', true);
		assert.ok(failed.beforeTool('replace_string_in_file', rename));
	});

	it('treats a relative read and an absolute edit as the same file, and tracks changed files and lines', () => {
		const tracker = new VerificationTracker();
		tracker.afterTool('read_file', { filePath: 'src/a.ts' }, 'code', false);
		assert.equal(tracker.beforeTool('replace_string_in_file', { filePath: '/w/src/a.ts', oldString: 'a', newString: 'b\nc' }), undefined);
		tracker.afterTool('replace_string_in_file', { filePath: '/w/src/a.ts', oldString: 'a', newString: 'b\nc' }, 'ok', false);
		assert.equal(tracker.changedFiles.length, 1);
		assert.equal(tracker.changedLines, 2);
	});
});

// A scripted model cannot react, so these scripts are written in the order a weak model would act.
const profile = { id: 'teenva-ai', vision: false, maxInputTokens: 128_000, maxOutputTokens: 16_000 };

function call(id: string, name: string, input: Record<string, unknown>): ModelResponse {
	return { toolCalls: [{ id, name, input }] };
}

async function run(host: MemoryHost, script: ModelResponse[], extra: Partial<RunOptions> = {}) {
	return runAgent({ profile, host, mode: 'agent', userMessage: 'Fix the bug', model: scriptModel(script), backoff: async () => {}, harnessTools: true, approve: async () => true, maxTurns: 30, ...extra });
}

function toolTexts(result: { messages: Array<{ role: string; content: string }> }): string[] {
	return result.messages.filter(message => message.role === 'tool').map(message => message.content);
}

describe('scripted weak model: the gates nudge once, then let it proceed', () => {
	it('read before edit: the first blind edit is blocked, the retry after reading works', async () => {
		const host = new MemoryHost('/repo');
		host.files.set('/repo/a.ts', 'one\n');
		const result = await run(host, [
			call('e1', 'edit', { path: 'a.ts', old: 'one', new: 'two' }),
			call('r', 'read_files', { files: [{ path: 'a.ts' }] }),
			call('e2', 'edit', { path: 'a.ts', old: 'one', new: 'two' }),
			call('c', 'run_terminal', { command: 'npm test' }),
			call('f', 'finish', { summary: 'done', files: ['a.ts'] }),
		]);
		const texts = toolTexts(result);
		assert.match(texts[0]!, /Blocked once: .*a\.ts has not been read/);
		assert.equal(host.files.get('/repo/a.ts'), 'two\n');
		assert.equal(result.stopReason, 'finish');
	});

	it('read before edit: a model that just repeats the edit is not deadlocked', async () => {
		const host = new MemoryHost('/repo');
		host.files.set('/repo/a.ts', 'one\n');
		const result = await run(host, [
			call('e1', 'edit', { path: 'a.ts', old: 'one', new: 'two' }),
			call('e2', 'edit', { path: 'a.ts', old: 'one', new: 'two' }),
			call('c', 'run_terminal', { command: 'npm test' }),
			call('f', 'finish', { summary: 'done' }),
		]);
		assert.equal(host.files.get('/repo/a.ts'), 'two\n');
		assert.equal(result.stopReason, 'finish');
	});

	it('edits blocked together in one reply count as one mistake, so the run goes on', async () => {
		const host = new MemoryHost('/repo');
		const names = Array.from({ length: 8 }, (_, index) => `f${index}.ts`);
		names.forEach(name => host.files.set(`/repo/${name}`, 'one\n'));
		const edits = (round: string) => ({ toolCalls: names.map(name => ({ id: `${round}-${name}`, name: 'edit', input: { path: name, old: 'one', new: 'two' } })) });
		const result = await run(host, [
			edits('a'),
			call('r', 'read_files', { files: names.map(path => ({ path })) }),
			edits('b'),
			{ text: 'done' },
		], { guards: { verify: false, review: false, requirements: false } });
		assert.equal(toolTexts(result).filter(text => /Blocked once/.test(text)).length, names.length);
		assert.notEqual(result.stopReason, 'mistake_limit');
		assert.ok(names.every(name => host.files.get(`/repo/${name}`) === 'two\n'));
	});

	it('six calls that really fail in one reply still stop the run', async () => {
		const host = new MemoryHost('/repo');
		host.files.set('/repo/a.ts', 'one\n');
		const reads = { toolCalls: Array.from({ length: 6 }, (_, index) => ({ id: `r${index}`, name: 'edit', input: { path: 'a.ts', old: `missing ${index}`, new: 'two' } })) };
		const result = await run(host, [reads, { text: 'done' }], { guards: { readBeforeEdit: false, referencesBeforeChange: false } });
		assert.equal(result.stopReason, 'mistake_limit');
	});

	it('guards can be switched off', async () => {
		const host = new MemoryHost('/repo');
		host.files.set('/repo/a.ts', 'one\n');
		await run(host, [call('e1', 'edit', { path: 'a.ts', old: 'one', new: 'two' }), { text: 'ok' }], { guards: { readBeforeEdit: false, verify: false } });
		assert.equal(host.files.get('/repo/a.ts'), 'two\n');
	});

	it('verify before finishing: finish is refused with no check, accepted after one', async () => {
		const host = new MemoryHost('/repo');
		host.files.set('/repo/package.json', '{"scripts":{"test":"node --test"}}');
		host.files.set('/repo/a.ts', 'one\n');
		const result = await run(host, [
			call('r', 'read_files', { files: [{ path: 'a.ts' }] }),
			call('e', 'edit', { path: 'a.ts', old: 'one', new: 'two' }),
			call('f1', 'finish', { summary: 'done' }),
			call('c', 'run_terminal', { command: 'npm test' }),
			call('f2', 'finish', { summary: 'done' }),
		]);
		const texts = toolTexts(result);
		assert.match(texts[2]!, /finish refused: You changed a\.ts but have not checked/);
		assert.equal(result.stopReason, 'finish');
		assert.deepEqual(host.commands, ['npm test']);
	});

	it('verify before finishing: a plain text stop is nudged and a stubborn model still ends', async () => {
		const host = new MemoryHost('/repo');
		host.files.set('/repo/package.json', '{"scripts":{"test":"node --test"}}');
		host.files.set('/repo/a.ts', 'one\n');
		const result = await run(host, [
			call('r', 'read_files', { files: [{ path: 'a.ts' }] }),
			call('e', 'edit', { path: 'a.ts', old: 'one', new: 'two' }),
			{ text: 'All fixed.' },
		]);
		const nudges = result.messages.filter(message => message.role === 'user' && /have not checked/.test(message.content));
		assert.equal(nudges.length, VerificationTracker.MAX_NUDGES);
		assert.equal(result.stopReason, 'model_stop');
	});

	it('verify before finishing: a workspace with no manifest has nothing to run, so no nudge', async () => {
		const host = new MemoryHost('/repo');
		host.files.set('/repo/a.ts', 'one\n');
		const result = await run(host, [
			call('r', 'read_files', { files: [{ path: 'a.ts' }] }),
			call('e', 'edit', { path: 'a.ts', old: 'one', new: 'two' }),
			{ text: 'All fixed.' },
		]);
		assert.equal(result.messages.filter(message => message.role === 'user' && /have not checked/.test(message.content)).length, 0);
	});

	it('requirements: an item the final answer leaves out is named once, then the run finishes', async () => {
		const host = new MemoryHost('/repo');
		host.files.set('/repo/a.ts', 'one\n');
		const result = await run(host, [
			call('r', 'read_files', { files: [{ path: 'a.ts' }] }),
			call('e', 'edit', { path: 'a.ts', old: 'one', new: 'two' }),
			call('c', 'run_terminal', { command: 'npm test' }),
			{ ...call('f1', 'finish', { summary: 'Retry option added.' }), text: 'Requirements:\n- [ ] add retry option\n- [ ] update readme docs' },
			call('f2', 'finish', { summary: 'Retry option added.' }),
		], { userMessage: LONG_PROMPT });
		const refused = toolTexts(result).filter(text => /finish refused/.test(text));
		assert.equal(refused.length, 1);
		assert.match(refused[0]!, /update readme docs/);
		assert.equal(result.stopReason, 'finish');
	});

	it('requirements: a question turn is left alone', async () => {
		const result = await run(new MemoryHost('/repo'), [{ text: 'It works like this.' }], { userMessage: 'How does the loader work?' });
		assert.equal(result.stopReason, 'model_stop');
		assert.equal(result.messages.filter(message => message.role === 'user').length, 2, 'only the empty-agent nudge');
	});

	it('review: a three-file change gets one review nudge (L0), then finishes', async () => {
		const host = new MemoryHost('/repo');
		const files = ['a.ts', 'b.ts', 'c.ts'];
		for (const file of files) {
			host.files.set(`/repo/${file}`, 'one\n');
		}
		const script: ModelResponse[] = [];
		for (const file of files) {
			script.push(call(`r-${file}`, 'read_files', { files: [{ path: file }] }), call(`e-${file}`, 'edit', { path: file, old: 'one', new: 'two' }));
		}
		script.push(call('c', 'run_terminal', { command: 'npm test' }), call('f1', 'finish', { summary: 'done' }), call('f2', 'finish', { summary: 'done' }));
		const result = await run(host, script, { userMessage: 'Fix it', guards: { requirements: false } });
		const refused = toolTexts(result).filter(text => /finish refused/.test(text));
		assert.equal(refused.length, 1);
		assert.match(refused[0]!, /review subagent/);
		assert.equal(result.stopReason, 'finish');
	});

	it('review (L1): backend findings go into the nudge and the diff was redacted', async () => {
		const host = new MemoryHost('/repo');
		const files = ['a.ts', 'b.ts', 'c.ts'];
		for (const file of files) {
			host.files.set(`/repo/${file}`, 'one\n');
		}
		const bodies: Array<{ diff: string }> = [];
		const reviewBackend = {
			has: async () => true,
			post: async (feature: string, _path: string, body: unknown) => {
				bodies.push(body as { diff: string });
				return feature === 'review'
					? { findings: [{ severity: 'high', file: 'b.ts', line: 1, category: 'bug', finding: 'unchecked null' }], summary: '', rubric_version: '1' }
					: undefined;
			},
		} as unknown as FinishReviewBackend;
		host.commandResults = [{ exitCode: 0, output: 'tests ok' }, { exitCode: 0, output: '+password = "hunter2"\n+two' }];
		const script: ModelResponse[] = [];
		for (const file of files) {
			script.push(call(`r-${file}`, 'read_files', { files: [{ path: file }] }), call(`e-${file}`, 'edit', { path: file, old: 'one', new: 'two' }));
		}
		script.push(call('c', 'run_terminal', { command: 'npm test' }), call('f1', 'finish', { summary: 'done' }), call('f2', 'finish', { summary: 'done' }));
		const result = await run(host, script, { userMessage: 'Fix it', guards: { requirements: false, reviewBackend } });
		assert.match(toolTexts(result).join('\n'), /unchecked null/);
		assert.equal(bodies.length, 2);
		assert.doesNotMatch(JSON.stringify(bodies), /hunter2/);
		assert.equal(result.stopReason, 'finish');
	});

	it('plan mode: a thin multi-file plan is sent back twice, then accepted with a warning; a trivial plan is not', async () => {
		const thin = '1. Change the client\n2. Update the loader\n3. Update the docs\n4. Clean up';
		const plan = (id: string, text: string) => call(id, 'present_plan', { plan: text });
		const repaired = await run(new MemoryHost('/repo'), [plan('p1', thin), plan('p2', thin), plan('p3', thin)], { mode: 'plan' });
		assert.equal(repaired.stopReason, 'plan');
		assert.equal(toolTexts(repaired).filter(text => /not accepted yet/.test(text)).length, 2);
		assert.match(repaired.finalText ?? '', /Plan check: the plan was accepted with open issues/);

		const fixed = await run(new MemoryHost('/repo'), [plan('p1', thin), plan('p2', '1. Edit src/a.ts\n2. Edit src/b.ts\n3. Run npm test\nRisks: a rename could break callers.')], { mode: 'plan' });
		assert.equal(fixed.stopReason, 'plan');
		assert.doesNotMatch(fixed.finalText ?? '', /Plan check/);

		const trivial = await run(new MemoryHost('/repo'), [plan('p1', 'Fix the typo in README.md')], { mode: 'plan' });
		assert.equal(trivial.stopReason, 'plan');
		assert.equal(toolTexts(trivial).length, 1);
	});
});

describe('quality nudge at finish (4.6.F2)', () => {
	it('is shown once, only when the check finds something, and never blocks a failing check', async () => {
		const input = { changedFiles: 1, quality: async () => 'src/a.ts:10 function is 130 lines (limit 60)' };
		const guard = new FinishGuard();
		assert.match(await guard.quality(input) ?? '', /130 lines/);
		assert.equal(await guard.quality(input), undefined, 'once per turn');
		assert.equal(guard.asked.quality, true);
		assert.equal(await new FinishGuard().quality({ changedFiles: 1, quality: async () => undefined }), undefined);
		assert.equal(await new FinishGuard().quality({ changedFiles: 1, quality: async () => { throw new Error('index missing'); } }), undefined);
		assert.equal(await new FinishGuard({ quality: false }).quality(input), undefined);
		assert.equal(await new FinishGuard().quality({ changedFiles: 1 }), undefined, 'no check supplied');
	});
});

describe('references gate with code-index locations (P0-C.3.F2)', () => {
	const rename = { filePath: 'src/greet.ts', oldString: 'export function greet(name: string) {', newString: 'export function greet(name: string, punct: string) {' };
	const locate = () => ({ definitionFiles: ['src/greet.ts'], callerFiles: ['src/main.ts', 'src/util.ts'] });

	it('blocks until the definition and a caller are covered, then lets the edit through', () => {
		const tracker = new VerificationTracker({ symbolLocations: locate, lookupTool: 'search' });
		tracker.afterTool('read_file', { filePath: 'src/greet.ts' }, 'code', false);
		const first = tracker.beforeTool('replace_string_in_file', rename) ?? '';
		assert.match(first, /signature of exported `greet`/);
		assert.match(first, /src\/main\.ts|src\/util\.ts/);
		assert.equal(tracker.beforeTool('replace_string_in_file', rename), undefined, 'no deadlock');

		const ready = new VerificationTracker({ symbolLocations: locate });
		ready.afterTool('read_file', { filePath: 'src/greet.ts' }, 'code', false);
		ready.afterTool('read_file', { filePath: 'src/main.ts' }, 'code', false);
		assert.equal(ready.beforeTool('replace_string_in_file', rename), undefined);
	});

	it('a search hit on a caller path also covers it', () => {
		const tracker = new VerificationTracker({ symbolLocations: locate });
		tracker.afterTool('read_file', { filePath: 'src/greet.ts' }, 'code', false);
		tracker.afterTool('grep_search', { query: 'greet' }, 'src/util.ts:1: greet("x")\n', false);
		assert.equal(tracker.beforeTool('replace_string_in_file', rename), undefined);
	});
});
