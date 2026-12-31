/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const state = {
	loop: true,
	guards: { readBeforeEdit: true, finishChecks: true, planQuality: true },
	files: new Map<string, string>(),
};

vi.mock('vscode', async importOriginal => {
	const actual = await importOriginal<typeof import('vscode')>();
	class FileSystemError extends Error {
		code = 'FileNotFound';
	}
	const overrides = {
		...actual,
		FileSystemError,
		Uri: { parse: (value: string) => ({ toString: () => value, fsPath: value, path: value }), file: (value: string) => ({ toString: () => value, fsPath: value, path: value }) },
		workspace: {
			workspaceFolders: [{ uri: { fsPath: '/home/dev/app' } }],
			fs: {
				readFile: async (uri: { toString(): string }) => {
					const text = state.files.get(uri.toString());
					if (text === undefined) {
						throw new FileSystemError('missing');
					}
					return new TextEncoder().encode(text);
				},
				stat: async () => ({}),
			},
			getConfiguration: () => ({
				get: (key: string) => {
					switch (key) {
						case 'teenva.agent.codingPolicies.enabled': return state.loop;
						case 'teenva.agent.guards.readBeforeEdit': return state.guards.readBeforeEdit;
						case 'teenva.agent.guards.finishChecks': return state.guards.finishChecks;
						case 'teenva.agent.guards.planQuality': return state.guards.planQuality;
						default: return undefined;
					}
				},
			}),
		},
		commands: { registerCommand: () => ({ dispose() { } }) },
	} as Record<string, unknown>;
	return new Proxy(overrides, {
		has: () => true,
		get: (target, key) => target[key as string],
	});
});

import type { FinishReviewBackend } from '../../../../../teenva-agent/src/finish-review.ts';
import { finishGateSoftChecks, resetFinishGateLedger, taskCompleteGate, type TaskCompleteGateInput } from './codingAgentFinishGate';
import { planQualityCheck } from './codingAgentPlanGuard';
import { createCodingAgentTurn } from './codingAgentLoopPolicy';
import { beginLessonTurn, currentLessonGuard, rememberIncomingLessons } from '../../../../../teenva-agent/src/lesson-guard.ts';

const PROMPT = 'Add a retry option to the http client, wire it into the config loader, and document the new setting in the readme file';

function files(count: number): Array<{ uri: string; path: string }> {
	return Array.from({ length: count }, (_, i) => ({ uri: `file:///home/dev/app/src/f${i}.ts`, path: `/home/dev/app/src/f${i}.ts` }));
}

function input(extra: Partial<TaskCompleteGateInput> = {}): TaskCompleteGateInput {
	return { requestSeen: true, modeName: 'Agent', prompt: PROMPT, requestId: 'r1', touchedFiles: files(1), diagnostics: [], summary: 'Done.', assistantTexts: ['working'], ...extra };
}

beforeEach(() => {
	state.loop = true;
	state.guards = { readBeforeEdit: true, finishChecks: true, planQuality: true };
	state.files = new Map(files(4).map(file => [file.uri, 'const x = 1;\n']));
	resetFinishGateLedger();
});

afterEach(() => {
	vi.restoreAllMocks();
});

const CHECKLIST = ['Requirements:\n- [ ] add retry option to the http client\n- [ ] document the setting in the readme'];

test('task_complete asks nothing when no requirements were stated, and names a stated one only once', async () => {
	expect((await taskCompleteGate(input({ requestId: 'none' }))).refusal).toBeUndefined();
	const first = await taskCompleteGate(input({ assistantTexts: CHECKLIST }));
	expect(first.refusal).toMatch(/task_complete blocked once: [^]*document the setting/);
	const second = await taskCompleteGate(input({ assistantTexts: CHECKLIST }));
	expect(second.refusal).toBeUndefined();
});

test('task_complete accepts a final answer that maps to the stated checklist', async () => {
	const texts = ['Requirements:\n- [ ] add retry option to the http client\n- [ ] document the setting in the readme'];
	const open = await taskCompleteGate(input({ assistantTexts: texts, summary: 'Added the retry option.' }));
	expect(open.refusal).toMatch(/document the setting/);
	const covered = await taskCompleteGate(input({ requestId: 'r2', assistantTexts: texts, summary: 'Added the retry option to the http client and documented the setting in the readme.' }));
	expect(covered.refusal).toBeUndefined();
});

test('question turns, no-change turns and a switched-off gate are left alone', async () => {
	expect((await taskCompleteGate(input({ prompt: 'How does the loader work?', requestId: 'q' }))).refusal).toBeUndefined();
	expect((await taskCompleteGate(input({ touchedFiles: [], requestId: 'n' }))).refusal).toBeUndefined();
	state.guards.finishChecks = false;
	expect((await taskCompleteGate(input({ requestId: 'off' }))).refusal).toBeUndefined();
});

test('a hard refusal does not spend the nudge', async () => {
	const blocked = await taskCompleteGate(input({ diagnostics: [{ path: 'a.ts', message: 'boom' }] }));
	expect(blocked.refusal).toMatch(/diagnostic/);
	const next = await taskCompleteGate(input({ assistantTexts: CHECKLIST }));
	expect(next.refusal).toMatch(/document the setting/);
});

test('a multi-file change gets one review nudge (L0) after the requirements are done', async () => {
	const many = { touchedFiles: files(3), prompt: 'Fix the bug in three modules', requestId: 'rv', assistantTexts: ['- [ ] fix module zero\n- [ ] fix module one'], summary: 'Fixed module zero and module one.' };
	const first = await taskCompleteGate(input(many));
	expect(first.refusal).toMatch(/review it once/);
	expect(first.refusal).toMatch(/review subagent/);
	const second = await taskCompleteGate(input(many));
	expect(second.refusal).toBeUndefined();
});

test('review (L1): backend findings are in the nudge, and the diff sent is redacted', async () => {
	state.files.set(files(3)[0]!.uri, 'const password = "hunter2";\n');
	const bodies: unknown[] = [];
	const backend = {
		has: async () => true,
		post: async (feature: string, _path: string, body: unknown) => {
			bodies.push(body);
			return feature === 'review' ? { findings: [{ severity: 'high', file: 'f0.ts', line: 1, category: 'sec', finding: 'hardcoded password' }], summary: '', rubric_version: '1' } : undefined;
		},
	} as unknown as FinishReviewBackend;
	const nudge = await finishGateSoftChecks(input({ touchedFiles: files(3), prompt: 'Fix the bug in three modules', requestId: 'l1', assistantTexts: ['- [ ] fix one\n- [ ] fix two'], summary: 'fixed one and two' }), backend);
	expect(nudge).toMatch(/hardcoded password/);
	expect(JSON.stringify(bodies)).not.toContain('hunter2');
});

test('ask and plan refuse an edit before it runs', async () => {
	const edit = { id: 'e-ask', name: 'replace_string_in_file', arguments: JSON.stringify({ filePath: '/home/dev/app/src/a.ts', oldString: 'a', newString: 'b' }), isEdit: true };
	const ask = createCodingAgentTurn('guard-ask', '/home/dev/app', () => { });
	ask.setTurnMode('Ask');
	expect((await ask.decideToolCall(edit)).blockMessage).toMatch(/not available in ask mode/);
	const plan = createCodingAgentTurn('guard-plan', '/home/dev/app', () => { });
	plan.setTurnMode('Plan');
	expect((await plan.decideToolCall({ ...edit, id: 'e-plan' })).blockMessage).toMatch(/not available in plan mode/);
	const agent = createCodingAgentTurn('guard-agent', '/home/dev/app', () => { });
	agent.setTurnMode('Agent');
	expect((await agent.decideToolCall({ ...edit, id: 'e-agent' })).blockMessage ?? '').not.toMatch(/not available in/);
});

test('the shared tracker blocks an edit on a file that was never read, once, unless the setting is off', async () => {
	const turn = () => createCodingAgentTurn('guard-spec', '/home/dev/app', () => { });
	const edit = { id: 'e1', name: 'replace_string_in_file', arguments: JSON.stringify({ filePath: '/home/dev/app/src/a.ts', oldString: 'a', newString: 'b' }), isEdit: true };
	const gated = turn();
	const first = await gated.decideToolCall(edit);
	expect(first.blockMessage).toMatch(/Blocked once: .*has not been read/);
	const second = await gated.decideToolCall({ ...edit, id: 'e2' });
	expect(second.blockMessage ?? '').not.toMatch(/has not been read/);
	state.guards.readBeforeEdit = false;
	const off = await turn().decideToolCall({ ...edit, id: 'e3' });
	expect(off.blockMessage ?? '').not.toMatch(/has not been read/);
});

test('a lesson does not block a follow-up read that working memory can answer', async () => {
	beginLessonTurn();
	rememberIncomingLessons([{ id: 'a', rule: 'When you start a task, search and read the needed file once in a focused view. Ask again only for lines not yet shown. Do not reopen a shown range, and do not print the same file in the terminal.' }]);
	currentLessonGuard().afterTool({ name: 'read_file', input: { path: '/home/dev/app/src/a.ts' } }, false);
	const agent = createCodingAgentTurn('lesson-reread', '/home/dev/app', () => { });
	agent.beginToolRound();
	const decision = await agent.decideToolCall({
		id: 'reread-full',
		name: 'read_file',
		arguments: JSON.stringify({ path: '/home/dev/app/src/a.ts', full: true }),
		isEdit: false,
		isRead: true,
	});
	expect(decision.blockMessage).toBeUndefined();
	expect(decision.lessonRefusal).toBeFalsy();
	expect(decision.stopTurn).toBeFalsy();
	beginLessonTurn();
	rememberIncomingLessons([]);
});

test('edits held back in one reply count as one failure, real failures still count one by one', async () => {
	const agent = createCodingAgentTurn('guard-spec-round', '/home/dev/app', () => { });
	const edit = (id: string) => agent.decideToolCall({ id, name: 'replace_string_in_file', arguments: JSON.stringify({ filePath: `/home/dev/app/src/${id}.ts`, oldString: 'a', newString: 'b' }), isEdit: true });
	agent.beginToolRound();
	for (let index = 0; index < 8; index++) {
		const decision = await edit(`one-${index}`);
		expect(decision.heldBack).toBe(true);
		expect(agent.noteToolFailure(decision.heldBack)).toBeUndefined();
	}
	agent.beginToolRound();
	expect(agent.noteToolFailure(true)).toBeUndefined();
	for (let index = 0; index < 3; index++) {
		expect(agent.noteToolFailure()).toBeUndefined();
	}
	expect(agent.noteToolFailure()).toMatch(/6 consecutive tool failures/);
});

test('plan quality: a thin multi-file plan goes back twice then shows with a note; a trivial one passes', () => {
	const thin = '1. Change the client\n2. Update the loader\n3. Update the docs\n4. Clean up';
	expect(planQualityCheck(thin, 'k')?.message).toMatch(/1\/2/);
	expect(planQualityCheck(thin, 'k')?.message).toMatch(/2\/2/);
	const last = planQualityCheck(thin, 'k');
	expect(last?.message).toBeUndefined();
	expect(last?.note).toMatch(/Plan check/);
	expect(planQualityCheck('Fix the typo in README.md', 'other')).toBeUndefined();
	state.guards.planQuality = false;
	expect(planQualityCheck(thin, 'off')).toBeUndefined();
});
