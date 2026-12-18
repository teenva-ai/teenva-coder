/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

/**
 * The editor path of the knowledge injection, driven with a scripted fake service (no pack, no model, no network):
 * protocol and digest in the context block, the per-turn rules and their shared budget, the glob attach and the detector
 * line on tool results, and the advice-only finish checklist.
 */

const state = {
	folders: [] as string[],
	injection: 'on' as string,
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
			get workspaceFolders() {
				return state.folders.map(fsPath => ({ uri: { fsPath } }));
			},
			textDocuments: [],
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
						case 'teenva.agent.useCopilotLoop': return true;
						case 'teenva.agent.knowledgeInjection': return state.injection;
						case 'teenva.agent.guards.finishChecks': return false;
						case 'teenva.agent.guards.openTodos': return false;
						case 'teenva.agent.guards.staleRenames': return false;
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

import { DEFAULT_RULES, FakeKnowledgeService, SQL_DETECTOR } from '../../../../../teenva-agent/test/knowledge-fakes';
import { approxTokens } from '../../../../../teenva-agent/src/knowledge/protocol.ts';
import { taskCompleteGate } from './codingAgentFinishGate';
import { createCodingAgentTurn } from './codingAgentLoopPolicy';
import {
	assembleTeenvaContext, flushKnowledgeSessions, knowledgeCounters, knowledgeFinishAdvice, renderKnowledgeTurn, resetKnowledgeSessions, setKnowledgeSessionServiceForTests, startKnowledgeTurn,
} from './knowledgeSession';
import { teenvaKnowledgeInjection } from './teenvaSettings';

/** Rules that are not in the digest, so the per-turn and attach paths can show them. */
const OUT_OF_DIGEST = DEFAULT_RULES.map(rule => ({ ...rule, digest: false }));
const WITH_TOOL = ['read_file', 'best_practices', 'task_complete'];
const WITHOUT_TOOL = ['read_file', 'task_complete'];
const CLEAN = 'import db\ncur.execute("SELECT * FROM t WHERE id = ?", (x,))\n';
const VIOLATING = `${CLEAN}cur.execute(f"SELECT * FROM t WHERE id = {x}")\n`;

let dir: string;

function write(rel: string, text: string): void {
	const file = path.join(dir, rel);
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
}

function turnInput(extra: Record<string, unknown> = {}) {
	return {
		root: dir,
		sessionId: 'knowledge-session',
		mode: 'on' as const,
		query: 'Fix the sql query from user input in the report',
		historyLength: 0,
		toolNames: WITH_TOOL,
		window: 128_000,
		...extra,
	};
}

beforeEach(() => {
	dir = mkdtempSync(path.join(tmpdir(), 'teenva-knowledge-spec-'));
	state.folders = [dir];
	state.injection = 'on';
	state.files.clear();
	setKnowledgeSessionServiceForTests(new FakeKnowledgeService({ rules: OUT_OF_DIGEST.map((rule, index) => ({ ...rule, digest: index < 2 })), detectors: [SQL_DETECTOR] }));
});

afterEach(() => {
	resetKnowledgeSessions();
	setKnowledgeSessionServiceForTests(undefined);
	rmSync(dir, { recursive: true, force: true });
});

test('the setting reads on by default and normalises junk to on', () => {
	state.injection = undefined as unknown as string;
	expect(teenvaKnowledgeInjection()).toBe('on');
	state.injection = 'nonsense';
	expect(teenvaKnowledgeInjection()).toBe('on');
	state.injection = 'digest-only';
	expect(teenvaKnowledgeInjection()).toBe('digest-only');
	state.injection = 'off';
	expect(teenvaKnowledgeInjection()).toBe('off');
});

test('protocol and digest are in the context block, in order, and stay byte-identical for the whole session', async () => {
	const first = await startKnowledgeTurn(turnInput());
	expect(first?.system).toContain('## Engineering rules (Teenva knowledge)');
	expect(first?.system).toContain('call best_practices');
	expect(first?.system).toContain('Rule digest for this stack:');
	expect(first?.system).toContain('SEC-INJ-001');
	const context = assembleTeenvaContext({ contextText: '# Working style\nx', knowledgeSystem: first?.system, retrieved: 'Relevant code\nfoo', knowledgeRules: 'Rules that apply to this task:\nR', backendText: 'Backend' });
	expect(context.indexOf('# Working style')).toBeLessThan(context.indexOf('## Engineering rules'));
	expect(context.indexOf('Rule digest')).toBeLessThan(context.indexOf('Relevant code'));
	expect(context.indexOf('Relevant code')).toBeLessThan(context.indexOf('Rules that apply to this task'));
	// Another turn of the same session, another message: the system part does not move.
	const second = await startKnowledgeTurn(turnInput({ query: 'Now add logging', historyLength: 2 }));
	expect(second?.system).toBe(first?.system);
	// The digest was computed once.
	const calls = (first?.entry.session.service as FakeKnowledgeService).calls;
	expect(calls.digest).toBe(1);
});

test('the tool-less variant never mentions best_practices', async () => {
	const turn = await startKnowledgeTurn(turnInput({ toolNames: WITHOUT_TOOL }));
	expect(turn?.system).toContain('## Engineering rules (Teenva knowledge)');
	expect(turn?.system).not.toContain('best_practices');
	expect(turn?.system).toContain('Rule digest for this stack:');
});

test('mode off adds nothing: no session, no files, and the context is what it was before', async () => {
	expect(await startKnowledgeTurn(turnInput({ mode: 'off' }))).toBeUndefined();
	expect(await renderKnowledgeTurn(undefined, 'anything')).toBe('');
	expect(existsSync(path.join(dir, '.teenva'))).toBe(false);
	const before = ['# Working style', 'Relevant code', 'Backend'].join('\n\n');
	expect(assembleTeenvaContext({ contextText: '# Working style', knowledgeSystem: undefined, retrieved: 'Relevant code', knowledgeRules: '', backendText: 'Backend' })).toBe(before);
	// A tool result is untouched too: no session was ever created for this chat.
	write('app/db.py', VIOLATING);
	const agent = createCodingAgentTurn('knowledge-session', dir, () => { });
	const settled = await agent.settleToolResult({ id: 'a', name: 'read_file', arguments: JSON.stringify({ filePath: path.join(dir, 'app/db.py') }), isEdit: false, isSubagent: false }, 'file text', false, false);
	expect(settled.text).toBe('file text');
});

test('digest-only keeps the protocol and digest and adds nothing per task or per file', async () => {
	const turn = await startKnowledgeTurn(turnInput({ mode: 'digest-only' }));
	expect(turn?.system).toContain('Rule digest for this stack:');
	expect(await renderKnowledgeTurn(turn, '')).toBe('');
	expect((turn?.entry.session.service as FakeKnowledgeService).calls.query).toHaveLength(0);
	write('app/db.py', CLEAN);
	const agent = createCodingAgentTurn('knowledge-session', dir, () => { });
	const settled = await agent.settleToolResult({ id: 'a', name: 'read_file', arguments: JSON.stringify({ filePath: path.join(dir, 'app/db.py') }), isEdit: false, isSubagent: false }, 'file text', false, false);
	expect(settled.text).toBe('file text');
});

test('the per-turn rules come after the retrieved code and share its budget', async () => {
	setKnowledgeSessionServiceForTests(new FakeKnowledgeService({ rules: OUT_OF_DIGEST }));
	const turn = await startKnowledgeTurn(turnInput({ window: 128_000 }));
	const block = await renderKnowledgeTurn(turn, 'retrieved '.repeat(100));
	expect(block).toContain('Rules that apply to this task');
	expect(block).toContain('SEC-INJ-001');
	expect(approxTokens(block)).toBeLessThanOrEqual(400);
	// The same turn renders the same text on every tool round, and the rule is recorded once.
	expect(await renderKnowledgeTurn(turn, 'retrieved '.repeat(100))).toBe(block);
	expect(turn?.entry.session.ledger.counters.turnBlocks).toBe(1);

	// A small window with large pre-retrieval still keeps the turn floor (≥ 80 tokens of room).
	resetKnowledgeSessions();
	const small = await startKnowledgeTurn(turnInput({ window: 8_192, sessionId: 'small-window' }));
	const floored = await renderKnowledgeTurn(small, 'x'.repeat(4 * 1_300));
	expect(floored).toContain('Rules that apply to this task');
	expect(floored).toMatch(/\[[A-Z0-9]+(?:-[A-Z0-9]+)+\]/);
	const tight = await startKnowledgeTurn(turnInput({ window: 8_192, sessionId: 'small-window-2' }));
	const room = await renderKnowledgeTurn(tight, '');
	expect(approxTokens(room)).toBeLessThanOrEqual(110);
});

test('a turn that does not pass the confidence gate costs nothing', async () => {
	setKnowledgeSessionServiceForTests(new FakeKnowledgeService({ rules: OUT_OF_DIGEST, gatePasses: false }));
	const turn = await startKnowledgeTurn(turnInput());
	expect(await renderKnowledgeTurn(turn, '')).toBe('');
	expect(turn?.entry.session.ledger.counters.turnBlocks).toBe(0);
});

test('a read attaches the rules for that file once; an edit that breaks a rule gets the detector line with the rule id', async () => {
	setKnowledgeSessionServiceForTests(new FakeKnowledgeService({ rules: OUT_OF_DIGEST, detectors: [SQL_DETECTOR] }));
	await startKnowledgeTurn(turnInput());
	write('app/db.py', CLEAN);
	const agent = createCodingAgentTurn('knowledge-session', dir, () => { });
	const file = path.join(dir, 'app/db.py');
	const read = (id: string) => agent.settleToolResult({ id, name: 'read_file', arguments: JSON.stringify({ filePath: file }), isEdit: false, isSubagent: false }, 'file text', false, false);
	const first = await read('r1');
	expect(first.text).toContain('Rules for app/db.py (Teenva knowledge)');
	expect(first.text).toMatch(/\[CC-ERR-003\]|\[SEC-INJ-001\]/);
	expect((await read('r2')).text).toBe('file text');

	write('app/db.py', VIOLATING);
	const edit = await agent.settleToolResult({ id: 'e1', name: 'replace_string_in_file', arguments: JSON.stringify({ filePath: file, oldString: 'a', newString: 'b' }), isEdit: true, isSubagent: false }, 'ok', false, false);
	expect(edit.text).toContain('Knowledge check: app/db.py:3 [SEC-INJ-001] SQL is built with an f-string');
	// The same content is not reported twice.
	const again = await agent.settleToolResult({ id: 'e2', name: 'replace_string_in_file', arguments: JSON.stringify({ filePath: file, oldString: 'a', newString: 'b' }), isEdit: true, isSubagent: false }, 'ok', false, false);
	expect(again.text).not.toContain('Knowledge check');
	expect(knowledgeCounters(dir, 'knowledge-session')).toMatchObject({ knowledgeDetectorFindings: 1, knowledgeAttaches: 1 });
});

test('the finish checklist is advice: shown once, never a refusal, and nothing for off', async () => {
	await startKnowledgeTurn(turnInput());
	write('app/db.py', CLEAN);
	const file = path.join(dir, 'app/db.py');
	const agent = createCodingAgentTurn('knowledge-session', dir, () => { });
	await agent.settleToolResult({ id: 'r1', name: 'read_file', arguments: JSON.stringify({ filePath: file }), isEdit: false, isSubagent: false }, 'file text', false, false);
	write('app/db.py', VIOLATING);
	await agent.settleToolResult({ id: 'e1', name: 'replace_string_in_file', arguments: JSON.stringify({ filePath: file, oldString: 'a', newString: 'b' }), isEdit: true, isSubagent: false }, 'ok', false, false);

	const gateInput = { requestSeen: true, modeName: 'Agent', prompt: turnInput().query, requestId: 'req-1', touchedFiles: [{ uri: `file://${file}`, path: file }], diagnostics: [], summary: 'Done.', assistantTexts: ['working'] };
	state.files.set(`file://${file}`, VIOLATING);
	const first = await taskCompleteGate(gateInput);
	expect(first.refusal).toBeUndefined();
	expect(first.advice).toContain('Knowledge check (advice only');
	expect(first.advice).toContain('SEC-INJ-001');
	expect(first.advice!.split('\n').length).toBeLessThanOrEqual(14);
	// Once per task: the next attempt is exactly the gate without advice.
	const second = await taskCompleteGate(gateInput);
	expect(second.refusal).toBeUndefined();
	expect(second.advice).toBeUndefined();
	expect(knowledgeCounters(dir, 'knowledge-session')?.knowledgeChecklistShown).toBe(1);

	// A new task gets its own checklist.
	const third = await taskCompleteGate({ ...gateInput, requestId: 'req-2' });
	expect(third.advice).toContain('Knowledge check');

	state.injection = 'off';
	const off = await taskCompleteGate({ ...gateInput, requestId: 'req-3' });
	expect(off.advice).toBeUndefined();
});

test('finish advice uses sessionId when two sessions share a prompt', async () => {
	setKnowledgeSessionServiceForTests(new FakeKnowledgeService({ rules: OUT_OF_DIGEST, detectors: [SQL_DETECTOR] }));
	const prompt = turnInput().query!;
	await startKnowledgeTurn(turnInput({ sessionId: 'sess-a', query: prompt }));
	write('app/db.py', VIOLATING);
	const agentA = createCodingAgentTurn('sess-a', dir, () => { });
	await agentA.settleToolResult({
		id: 'e1',
		name: 'replace_string_in_file',
		arguments: JSON.stringify({ filePath: path.join(dir, 'app/db.py'), oldString: 'a', newString: 'b' }),
		isEdit: true,
		isSubagent: false,
	}, 'ok', false, false);
	expect(knowledgeCounters(dir, 'sess-a')?.knowledgeDetectorFindings).toBe(1);

	// Same prompt, later session is MRU and has no detector findings.
	await startKnowledgeTurn(turnInput({ sessionId: 'sess-b', query: prompt }));
	expect(knowledgeCounters(dir, 'sess-b')?.knowledgeDetectorFindings ?? 0).toBe(0);

	const forA = knowledgeFinishAdvice({
		key: 'finish-a',
		prompt,
		sessionId: 'sess-a',
		root: dir,
		changedFiles: ['app/db.py'],
	});
	expect(forA).toContain('SEC-INJ-001');
	expect(forA).toMatch(/app\/db\.py:\d+/);
	expect(knowledgeCounters(dir, 'sess-a')?.knowledgeChecklistShown).toBe(1);
	expect(knowledgeCounters(dir, 'sess-b')?.knowledgeChecklistShown ?? 0).toBe(0);

	const forB = knowledgeFinishAdvice({
		key: 'finish-b',
		prompt,
		sessionId: 'sess-b',
		root: dir,
		changedFiles: ['app/db.py'],
	});
	expect(forB ?? '').not.toMatch(/app\/db\.py:\d+/);
	expect(knowledgeCounters(dir, 'sess-a')?.knowledgeChecklistShown).toBe(1);
});

test('the ledger survives a restart of the session (state file next to the session history)', async () => {
	const turn = await startKnowledgeTurn(turnInput());
	write('app/db.py', CLEAN);
	const agent = createCodingAgentTurn('knowledge-session', dir, () => { });
	await agent.settleToolResult({ id: 'r1', name: 'read_file', arguments: JSON.stringify({ filePath: path.join(dir, 'app/db.py') }), isEdit: false, isSubagent: false }, 'file text', false, false);
	expect(turn?.entry.session.ledger.shown('CC-ERR-003') || turn?.entry.session.ledger.shown('SEC-INJ-001')).toBe(true);
	await flushKnowledgeSessions();
	const file = path.join(dir, '.teenva', 'sessions', 'knowledge-session.knowledge.json');
	expect(existsSync(file)).toBe(true);
	const saved = JSON.parse(readFileSync(file, 'utf8')) as { ledger: { shown: Record<string, unknown> } };
	expect(Object.keys(saved.ledger.shown).length).toBeGreaterThan(0);
	resetKnowledgeSessions();
	const restored = await startKnowledgeTurn(turnInput());
	for (const id of Object.keys(saved.ledger.shown)) {
		expect(restored?.entry.session.ledger.shown(id)).toBe(true);
	}
});
