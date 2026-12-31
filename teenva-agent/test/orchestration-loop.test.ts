import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { autoReviewNudge, autoReviewPrompt, autoReviewThreshold, hasReviewFindings } from '../src/auto-review.ts';
import { runHarnessTask } from '../src/harness/runner.ts';
import type { HarnessTask } from '../src/harness/types.ts';
import { MemoryHost } from '../src/memory-host.ts';
import { buildSystemPrompt, SYSTEM_PROMPT } from '../src/prompt.ts';
import { runAgent } from '../src/runtime.ts';
import { isVerifyNudge, verifyNudgeEnabledByEnv } from '../src/verification.ts';
import { DELEGATION_NOTE, delegationNoteEnabled, WORKING_STYLE_NOTE, workingStyleNote } from '../src/working-style.ts';
import type { AgentModel, ModelRequest, ModelResponse, RunOptions } from '../src/types.ts';

const profile = { id: 'teenva-ai', vision: false, maxInputTokens: 128_000, maxOutputTokens: 16_000 };

function call(id: string, name: string, input: Record<string, unknown>): ModelResponse {
	return { toolCalls: [{ id, name, input }] };
}

const FINDINGS = [{ severity: 'high', location: 'a.ts:1', finding: 'a.ts drops the null check; restore it.' }];

/** The parent follows its script; every review-profile request is answered by `reviewer` and counted. */
function modelWith(script: ModelResponse[], reviewer: () => ModelResponse): AgentModel & { reviewCalls: number; reviewPrompts: string[] } {
	let index = 0;
	const model = {
		reviewCalls: 0,
		reviewPrompts: [] as string[],
		async complete(request: ModelRequest): Promise<ModelResponse> {
			if (request.profile === 'review') {
				model.reviewPrompts.push(String(request.messages[0]?.content ?? ''));
				// The child sees the tool result of its own submit_review as the end of the run, so answer once.
				if (request.messages.some(message => message.role === 'tool')) {
					return { text: 'done' };
				}
				model.reviewCalls++;
				return reviewer();
			}
			const response = script[Math.min(index, script.length - 1)];
			index++;
			return response;
		},
	};
	return model;
}

const submitFindings = (): ModelResponse => call('rv', 'submit_review', { findings: FINDINGS });
const noFindings = (): ModelResponse => ({ text: 'No findings' });

function repo(count: number): MemoryHost {
	const host = new MemoryHost('/repo');
	for (let i = 0; i < count; i++) {
		host.files.set(`/repo/f${i}.ts`, 'one\n');
	}
	return host;
}

/** Read and edit `count` files, run a passing check, then finish twice. */
function editScript(count: number, extra: ModelResponse[] = []): ModelResponse[] {
	const script: ModelResponse[] = [];
	for (let i = 0; i < count; i++) {
		script.push(call(`r${i}`, 'read_files', { files: [{ path: `f${i}.ts` }] }), call(`e${i}`, 'edit', { path: `f${i}.ts`, old: 'one', new: 'two' }));
	}
	script.push(call('c', 'run_terminal', { command: 'npm test' }), ...extra, call('f1', 'finish', { summary: 'Edited the files.' }), call('f2', 'finish', { summary: 'Edited the files.' }));
	return script;
}

async function run(host: MemoryHost, model: AgentModel, extra: Partial<RunOptions> = {}) {
	return runAgent({ profile, host, mode: 'agent', userMessage: 'Fix the bug', model, backoff: async () => {}, harnessTools: true, approve: async () => true, maxTurns: 40, guards: { requirements: false, ...extra.guards }, ...extra, ...(extra.guards ? { guards: { requirements: false, ...extra.guards } } : {}) });
}

function toolTexts(result: { messages: Array<{ role: string; content: string }> }): string[] {
	return result.messages.filter(message => message.role === 'tool').map(message => message.content);
}

function withEnv<T>(name: string, value: string | undefined, body: () => Promise<T>): Promise<T> {
	const before = process.env[name];
	if (value === undefined) {
		delete process.env[name];
	} else {
		process.env[name] = value;
	}
	return body().finally(() => {
		if (before === undefined) {
			delete process.env[name];
		} else {
			process.env[name] = before;
		}
	});
}

describe('auto review before finish (6.12.F3)', () => {
	it('reviews a four-file change once, feeds the findings back, and allows the second finish', async () => {
		const model = modelWith(editScript(4), submitFindings);
		const result = await run(repo(4), model);
		const refused = toolTexts(result).filter(text => /finish refused/.test(text));
		assert.equal(refused.length, 1);
		assert.match(refused[0]!, /automatic review of your 4-file change/);
		assert.match(refused[0]!, /drops the null check/);
		assert.equal(model.reviewCalls, 1, 'one review run');
		assert.equal(result.stopReason, 'finish');
		assert.match(model.reviewPrompts[0]!, /4 files changed/);
		assert.match(model.reviewPrompts[0]!, /f3\.ts/);
	});

	it('does not review a three-file change automatically (the checklist nudge covers it)', async () => {
		const model = modelWith(editScript(3), submitFindings);
		const result = await run(repo(3), model);
		assert.equal(model.reviewCalls, 0);
		assert.match(toolTexts(result).join('\n'), /review subagent/);
		assert.equal(result.stopReason, 'finish');
	});

	it('a clean review ("No findings") lets the first finish through', async () => {
		const model = modelWith(editScript(4), noFindings);
		const result = await run(repo(4), model);
		assert.equal(model.reviewCalls, 1);
		assert.equal(toolTexts(result).filter(text => /finish refused/.test(text)).length, 0);
		assert.equal(result.stopReason, 'finish');
	});

	it('autoReviewFiles: 0 and TEENVA_AUTO_REVIEW_FILES=0 turn it off, and a larger N raises the bar', async () => {
		const off = modelWith(editScript(4), submitFindings);
		await run(repo(4), off, { guards: { autoReviewFiles: 0 } });
		assert.equal(off.reviewCalls, 0);
		const env = modelWith(editScript(4), submitFindings);
		await withEnv('TEENVA_AUTO_REVIEW_FILES', '0', () => run(repo(4), env));
		assert.equal(env.reviewCalls, 0);
		const high = modelWith(editScript(4), submitFindings);
		await run(repo(4), high, { guards: { autoReviewFiles: 5 } });
		assert.equal(high.reviewCalls, 0);
		const lower = modelWith(editScript(2), submitFindings);
		await run(repo(2), lower, { guards: { autoReviewFiles: 1 } });
		assert.equal(lower.reviewCalls, 1);
	});

	it('is off when the review guard is off, for child runs, and in plan mode', async () => {
		const guardOff = modelWith(editScript(4), submitFindings);
		await run(repo(4), guardOff, { guards: { review: false } });
		assert.equal(guardOff.reviewCalls, 0);
		const child = modelWith(editScript(4), submitFindings);
		await run(repo(4), child, { isChild: true });
		assert.equal(child.reviewCalls, 0);
		const plan = modelWith([{ text: 'Plan: edit four files.' }], submitFindings);
		await run(repo(4), plan, { mode: 'plan' });
		assert.equal(plan.reviewCalls, 0);
	});

	it('skips the automatic review when the model already reviewed the current edits', async () => {
		const reviewed = call('t', 'task', { profile: 'review', prompt: 'Review the four files' });
		const model = modelWith(editScript(4, [reviewed]), submitFindings);
		const result = await run(repo(4), model);
		assert.equal(model.reviewCalls, 1, 'only the model-requested review ran');
		assert.equal(toolTexts(result).filter(text => /automatic review/.test(text)).length, 0);
		assert.equal(result.stopReason, 'finish');
	});

	it('reviews again when the model edited after its own review... but only once per run', async () => {
		const script: ModelResponse[] = [];
		for (let i = 0; i < 4; i++) {
			script.push(call(`r${i}`, 'read_files', { files: [{ path: `f${i}.ts` }] }), call(`e${i}`, 'edit', { path: `f${i}.ts`, old: 'one', new: 'two' }));
		}
		script.push(call('t', 'task', { profile: 'review', prompt: 'Review' }), call('e9', 'edit', { path: 'f0.ts', old: 'two', new: 'three' }), call('c', 'run_terminal', { command: 'npm test' }), call('f1', 'finish', { summary: 'done' }), call('f2', 'finish', { summary: 'done' }), call('f3', 'finish', { summary: 'done' }));
		const model = modelWith(script, submitFindings);
		const result = await run(repo(4), model);
		assert.equal(model.reviewCalls, 2, 'the model review plus one automatic review');
		assert.equal(result.stopReason, 'finish');
	});

	it('a failing review never blocks the finish', async () => {
		const model = modelWith(editScript(4), () => ({ text: 'I could not review this.' }));
		const result = await run(repo(4), model);
		assert.equal(toolTexts(result).filter(text => /finish refused/.test(text)).length, 0);
		assert.equal(result.stopReason, 'finish');
	});

	it('helpers: threshold precedence, findings detection, prompt and nudge text', () => {
		assert.equal(autoReviewThreshold(undefined, {}), 3);
		assert.equal(autoReviewThreshold(undefined, { TEENVA_AUTO_REVIEW_FILES: '5' }), 5);
		assert.equal(autoReviewThreshold(undefined, { TEENVA_AUTO_REVIEW_FILES: 'off' }), 0);
		assert.equal(autoReviewThreshold(undefined, { TEENVA_AUTO_REVIEW_FILES: 'junk' }), 3);
		assert.equal(autoReviewThreshold(2, { TEENVA_AUTO_REVIEW_FILES: '9' }), 2);
		assert.equal(autoReviewThreshold(-1, {}), 0);
		assert.equal(hasReviewFindings('| Severity | Location | Finding |\n| --- | --- | --- |\n| high | a.ts:1 | x |'), true);
		assert.equal(hasReviewFindings('| Severity | Location | Finding |\n| --- | --- | --- |'), false);
		assert.equal(hasReviewFindings('No findings'), false);
		assert.equal(hasReviewFindings(undefined), false);
		assert.match(autoReviewPrompt({ files: ['a.ts'], intent: 'fix it', diff: '+x' }), /The request was: fix it[\s\S]*Diff:\n\+x/);
		assert.match(autoReviewPrompt({ files: ['a.ts'] }), /No diff is available/);
		assert.match(autoReviewNudge(4, 'table'), /4-file change found:\ntable/);
	});
});

describe('verification stop nudge in the standalone loop and the harness (6.7.F4)', () => {
	const task: HarnessTask = {
		id: 'nudge-task',
		title: 'edit, then stop without checking',
		prompt: 'Fix a.ts',
		files: { 'package.json': '{"scripts":{"test":"node --test"}}', 'a.ts': 'one\n' },
		// A weak model: edits and says it is done. After the nudge it runs the check.
		script: [
			call('r', 'read_files', { files: [{ path: 'a.ts' }] }),
			call('e', 'edit', { path: 'a.ts', old: 'one', new: 'two' }),
			{ text: 'All fixed.' },
			call('c', 'run_terminal', { command: 'npm test' }),
			call('f', 'finish', { summary: 'Fixed a.ts.' }),
		],
		judges: [{ type: 'checkedAfterEdit' }, { type: 'stopReason', reason: 'finish' }],
		guards: {},
	};

	it('the harness counts the nudge and the run recovers because of it', async () => {
		const result = await runHarnessTask(task);
		assert.equal(result.verifyNudges, 1);
		assert.equal(result.passed, true);
		assert.deepEqual(result.commands, ['npm test']);
	});

	it('without the nudge (guards.verify false) the harness sees no verify nudge and a stubborn model ends unchecked', async () => {
		const result = await runHarnessTask({ ...task, guards: { verify: false } });
		assert.equal(result.verifyNudges, 0);
		const unchecked = await runHarnessTask({ ...task, script: [task.script![0]!, task.script![1]!, { text: 'All fixed.' }], guards: { verify: false } });
		assert.equal(unchecked.verifyNudges, 0);
		assert.equal(unchecked.passed, false);
		assert.ok(unchecked.failureLabels.includes('no_verification'));
		assert.equal((await runHarnessTask({ ...task, script: [task.script![0]!, task.script![1]!, { text: 'All fixed.' }] })).verifyNudges, 2);
	});

	it('TEENVA_VERIFY_NUDGE=0 turns the nudge off; an explicit guards.verify wins', async () => {
		assert.equal(verifyNudgeEnabledByEnv({}), true);
		assert.equal(verifyNudgeEnabledByEnv({ TEENVA_VERIFY_NUDGE: 'off' }), false);
		const off = await withEnv('TEENVA_VERIFY_NUDGE', '0', () => runHarnessTask({ ...task, guards: {} }));
		assert.equal(off.verifyNudges, 0);
		const forced = await withEnv('TEENVA_VERIFY_NUDGE', '0', () => runHarnessTask({ ...task, guards: { verify: true } }));
		assert.equal(forced.verifyNudges, 1);
	});

	it('a stubborn model gets at most two nudges and the run still ends', async () => {
		const stubborn: HarnessTask = { ...task, script: [task.script![0]!, task.script![1]!, { text: 'Done.' }], judges: [] };
		const result = await runHarnessTask(stubborn);
		assert.equal(result.verifyNudges, 2);
		assert.equal(result.stopReason, 'model_stop');
	});

	it('isVerifyNudge matches both stop nudges and nothing else', () => {
		assert.equal(isVerifyNudge('You changed a.ts but have not checked the change since. Run the check'), true);
		assert.equal(isVerifyNudge('The last check failed and the change is not done. Read the failure'), true);
		assert.equal(isVerifyNudge('Call finish when the task is done'), false);
	});
});

describe('delegation guidance (6.11.F4)', () => {
	it('is short, static and names when to delegate and when not to', () => {
		assert.ok(DELEGATION_NOTE.length < 700, `${DELEGATION_NOTE.length} chars`);
		assert.match(DELEGATION_NOTE, /broad exploration/);
		assert.match(DELEGATION_NOTE, /review of a large change/);
		assert.match(DELEGATION_NOTE, /Independent questions may run as separate subagents/);
		assert.doesNotMatch(DELEGATION_NOTE, /best_of_n/);
		assert.match(DELEGATION_NOTE, /Do not delegate a small fix/);
		assert.doesNotMatch(DELEGATION_NOTE, /\d{4}-\d{2}-\d{2}/);
		assert.ok(WORKING_STYLE_NOTE.includes(DELEGATION_NOTE));
	});

	it('the switch removes the block, and the standalone system prompt prefix is unchanged', () => {
		assert.equal(delegationNoteEnabled({}), true);
		assert.equal(delegationNoteEnabled({ TEENVA_DELEGATION_NOTE: 'off' }), false);
		assert.equal(buildSystemPrompt({ maxOutputTokens: 32_000, rules: [], skillCatalog: '' }), SYSTEM_PROMPT);
		assert.doesNotMatch(SYSTEM_PROMPT, /Delegating/);
	});

	it('each host gets its own tool names', () => {
		const editor = /manage_todo_list|get_errors|vscode_askQuestions|runSubagent/;
		const standalone = /todo_write|run_tests|ask_user|\btask only for/;
		assert.match(WORKING_STYLE_NOTE, editor);
		assert.doesNotMatch(WORKING_STYLE_NOTE, standalone);
		assert.match(workingStyleNote('standalone'), standalone);
		assert.doesNotMatch(workingStyleNote('standalone'), editor);
		assert.equal(workingStyleNote('editor', { TEENVA_DELEGATION_NOTE: '0' }).includes('# Delegating'), false);
	});

	it('the whole working-style block stays small enough for a small-task prompt', () => {
		assert.ok(WORKING_STYLE_NOTE.length < 3_000, `${WORKING_STYLE_NOTE.length} chars`);
	});
});
