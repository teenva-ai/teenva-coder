import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MemoryHost } from '../src/memory-host.ts';
import { runAgent } from '../src/runtime.ts';
import { attachGuidance, attachableFile } from '../src/knowledge/attach.ts';
import { RulesLedger } from '../src/knowledge/ledger.ts';
import { buildFinishChecklist, FINISH_CHECK_MAX_LINES } from '../src/knowledge/finish-check.ts';
import {
	approxTokens, BEST_PRACTICES_TOOL, buildSystemKnowledge, KNOWLEDGE_PROTOCOL, KNOWLEDGE_PROTOCOL_NO_TOOL, knowledgeBudgets, MIN_TURN_FLOOR, normalizeInjectionMode,
} from '../src/knowledge/protocol.ts';
import { setKnowledgeService } from '../src/knowledge/provider.ts';
import { KnowledgeSession } from '../src/knowledge/session.ts';
import { classifyPhase, MIN_ROOM_TOKENS, renderTurnBlock, shouldQueryTurn, startTurnQuery, TURN_HEADER, turnRoom } from '../src/knowledge/turn.ts';
import { definitionsNamed } from '../src/tool-definitions.ts';
import type { KnowledgeResult } from '../src/knowledge/api.ts';
import { ModelError, type AgentModel, type ModelProfile, type ModelRequest, type ModelResponse, type RunOptions } from '../src/types.ts';
import { DEFAULT_RULES, FAKE_STACK, FakeKnowledgeService, SQL_DETECTOR } from './knowledge-fakes.ts';

const profile: ModelProfile = { id: 'teenva-ai', vision: false, maxInputTokens: 128_000, maxOutputTokens: 16_000 };
const ROOT = '/repo';
const GUARDS_OFF = { verify: false, requirements: false, review: false, referencesBeforeChange: false, staleRenames: false } as const;

function recorder(script: ModelResponse[]): { model: AgentModel; requests: ModelRequest[] } {
	const requests: ModelRequest[] = [];
	let index = 0;
	return {
		requests,
		model: {
			async complete(request: ModelRequest): Promise<ModelResponse> {
				requests.push(request);
				const response = script[Math.min(index, script.length - 1)];
				index++;
				return response;
			},
		},
	};
}

function call(id: string, name: string, input: Record<string, unknown>): ModelResponse {
	return { toolCalls: [{ id, name, input }] };
}

function workspace(files: Record<string, string> = {}): MemoryHost {
	const host = new MemoryHost(ROOT);
	for (const [name, content] of Object.entries(files)) {
		host.files.set(`${ROOT}/${name}`, content);
	}
	return host;
}

async function run(host: MemoryHost, script: ModelResponse[], extra: Partial<RunOptions> = {}) {
	const { model, requests } = recorder(script);
	const result = await runAgent({
		profile, host, mode: 'agent', userMessage: 'Please look at the database layer', model, backoff: async () => {},
		harnessTools: true, approve: async () => true, maxTurns: 12, guards: GUARDS_OFF, ...extra,
	});
	return { result, requests };
}

function toolTexts(result: { messages: Array<{ role: string; content: string }> }): string[] {
	return result.messages.filter(message => message.role === 'tool').map(message => message.content);
}

/** Rules that are not in the digest, so a glob attach or the checklist has something to say about them. */
const OUT_OF_DIGEST = DEFAULT_RULES.map(rule => ({ ...rule, digest: false }));
const WITH_UNATTACHED = [
	...OUT_OF_DIGEST,
	{ id: 'CC-FUNC-007', title: 'No mutable default arguments', text: 'Use None and create the value inside.', severity: 'warn' as const, globs: ['**/*.py'], noAttach: true },
];

const HEADING = '## Engineering rules (Teenva knowledge)';

/** Protocol and digest of a system prompt: from the heading to the end of the digest block. */
function knowledgeSection(system: string): string {
	const start = system.indexOf(HEADING);
	assert.ok(start >= 0, 'protocol heading is in the system prompt');
	const digest = system.indexOf('Rule digest for this stack:', start);
	assert.ok(digest > start, 'digest follows the protocol');
	const end = system.indexOf('\n\n', digest);
	return system.slice(start, end < 0 ? undefined : end);
}

function fake(options: ConstructorParameters<typeof FakeKnowledgeService>[0] = { rules: DEFAULT_RULES }): FakeKnowledgeService {
	return new FakeKnowledgeService(options);
}

describe('protocol and budgets', () => {
	it('fits about 150 tokens, is fixed text, and the tool-less variant never mentions the tool', () => {
		assert.ok(approxTokens(KNOWLEDGE_PROTOCOL) <= 150, `${approxTokens(KNOWLEDGE_PROTOCOL)} tokens`);
		assert.ok(approxTokens(KNOWLEDGE_PROTOCOL_NO_TOOL) < approxTokens(KNOWLEDGE_PROTOCOL));
		assert.match(KNOWLEDGE_PROTOCOL, /call best_practices/);
		assert.match(KNOWLEDGE_PROTOCOL, /new area/);
		assert.match(KNOWLEDGE_PROTOCOL, /name its id/);
		assert.match(KNOWLEDGE_PROTOCOL, /authoritative/);
		assert.match(KNOWLEDGE_PROTOCOL, /defers to the project/);
		assert.doesNotMatch(KNOWLEDGE_PROTOCOL_NO_TOOL, /best_practices|tool/i);
		assert.match(KNOWLEDGE_PROTOCOL_NO_TOOL, /name its id/);
	});

	it('adapts to the window: 8k gets a 250 digest and one per-turn rule, 32k and up 700 and 400', () => {
		const small = knowledgeBudgets(8_192);
		assert.equal(small.digest, 250);
		assert.equal(small.turnMaxRules, 1);
		assert.ok(small.turn <= 120);
		for (const window of [32_768, 128_000, 1_000_000]) {
			const large = knowledgeBudgets(window);
			assert.equal(large.digest, 700);
			assert.equal(large.turn, 400);
		}
		const middle = knowledgeBudgets(20_000);
		assert.ok(middle.digest > 250 && middle.digest < 700);
		assert.ok(middle.turn > small.turn && middle.turn < 400);
	});

	it('builds the same block every time and shrinks the digest to fit a tiny window', () => {
		const service = fake();
		const a = buildSystemKnowledge({ service, stack: FAKE_STACK, window: 128_000, hasTool: false });
		const b = buildSystemKnowledge({ service, stack: FAKE_STACK, window: 128_000, hasTool: false });
		assert.equal(a.text, b.text);
		assert.match(a.text, /Rule digest for this stack:/);
		assert.deepEqual(a.digestIds, ['SEC-INJ-001', 'CC-ERR-003', 'TST-FLK-002']);
		const withTool = buildSystemKnowledge({ service, stack: FAKE_STACK, window: 128_000, hasTool: true });
		assert.ok(withTool.text.startsWith(KNOWLEDGE_PROTOCOL));
		assert.equal(buildSystemKnowledge({ service: undefined, stack: FAKE_STACK, window: 128_000, hasTool: true }).text, '');
		const tiny = buildSystemKnowledge({ service, stack: FAKE_STACK, window: 1_024, hasTool: true });
		assert.equal(tiny.text, KNOWLEDGE_PROTOCOL, 'no room for a digest: the protocol alone');
	});

	it('normalises the setting', () => {
		assert.equal(normalizeInjectionMode(undefined), 'on');
		assert.equal(normalizeInjectionMode('digest-only'), 'digest-only');
		assert.equal(normalizeInjectionMode('off'), 'off');
		assert.equal(normalizeInjectionMode('nonsense'), 'on');
	});
});

describe('standalone prompt path', () => {
	it('puts protocol and digest in every request, before the volatile blocks, and does not change them across turns', async () => {
		const service = fake();
		const { requests } = await run(workspace({ 'src/a.py': 'x = 1\n' }), [
			call('1', 'read_files', { files: [{ path: 'src/a.py' }] }),
			call('2', 'read_files', { files: [{ path: 'src/a.py' }] }),
			{ text: 'done' },
		], { knowledge: { service }, rules: ['Be kind.'], userMessage: 'Hello there, look around' });
		assert.ok(requests.length >= 3);
		const first = knowledgeSection(requests[0].system);
		assert.match(first, /\[SEC-INJ-001\]/);
		assert.match(first, /call best_practices/, 'parent tools include best_practices, so the tool protocol is used');
		assert.ok(requests[0].tools.some(tool => tool.name === BEST_PRACTICES_TOOL), 'parent profile lists best_practices');
		for (const request of requests) {
			assert.equal(knowledgeSection(request.system), first);
		}
		const system = requests[0].system;
		assert.ok(system.indexOf(HEADING) > system.indexOf('Safety:'), 'after the core instructions');
		assert.ok(system.indexOf(HEADING) < system.indexOf('# Rules'), 'before the volatile blocks');
		assert.equal(service.calls.digest, 1, 'the digest is computed once per session');
		assert.equal(service.calls.detectStack, 1);
	});

	it('mode off leaves the prompt byte-identical to a run with no knowledge support at all', async () => {
		const script = [call('1', 'read_files', { files: [{ path: 'src/a.py' }] }), { text: 'done' }];
		const files = { 'src/a.py': 'x = 1\n' };
		const baseline = await run(workspace(files), script, { rules: ['Be kind.'] });
		const service = fake();
		const off = await run(workspace(files), script, { rules: ['Be kind.'], knowledge: { mode: 'off', service } });
		assert.deepEqual(off.requests.map(request => request.system), baseline.requests.map(request => request.system));
		assert.deepEqual(toolTexts(off.result), toolTexts(baseline.result));
		assert.equal(off.result.knowledge, undefined);
		assert.deepEqual(service.calls, { query: [], digest: 0, forFile: [], mustRulesFor: 0, detectStack: 0 });
		for (const request of baseline.requests) {
			assert.doesNotMatch(request.system, /Teenva knowledge|Rule digest/);
		}
		// Registered service, mode off: still nothing.
		setKnowledgeService(service);
		try {
			const registered = await run(workspace(files), script, { rules: ['Be kind.'], knowledge: { mode: 'off' } });
			assert.deepEqual(registered.requests.map(request => request.system), baseline.requests.map(request => request.system));
		} finally {
			setKnowledgeService(undefined);
		}
		assert.equal(service.calls.digest, 0);
	});

	it('without any service the prompt does not change either (no backend, no account)', async () => {
		const script = [{ text: 'done' }];
		const baseline = await run(workspace(), script, { knowledge: { mode: 'off' } });
		const noService = await run(workspace(), script, {});
		assert.deepEqual(noService.requests.map(request => request.system), baseline.requests.map(request => request.system));
	});

	it('digest-only: protocol and digest, but no per-turn rules, attach, detectors or checklist', async () => {
		const service = fake({ rules: DEFAULT_RULES, detectors: [SQL_DETECTOR] });
		const { result, requests } = await run(workspace({ 'app.py': 'x = 1\n' }), [
			call('1', 'read_files', { files: [{ path: 'app.py' }] }),
			call('2', 'edit', { path: 'app.py', old: 'x = 1', new: 'cur.execute(f"SELECT * FROM t WHERE id = {x}")' }),
			call('3', 'finish', { summary: 'done' }),
		], { knowledge: { mode: 'digest-only', service }, userMessage: 'Tighten the typescript types of the client' });
		assert.match(requests[0].system, /Rule digest for this stack/);
		assert.doesNotMatch(requests[0].system, /Rules that apply to this task/);
		assert.equal(service.calls.query.length, 0);
		assert.deepEqual(service.calls.forFile, []);
		assert.equal(service.calls.mustRulesFor, 0);
		for (const text of toolTexts(result)) {
			assert.doesNotMatch(text, /Rules for |Knowledge check/);
		}
		assert.equal(result.stopReason, 'finish');
	});

	it('attaches the rules of a file once, on the file that matches, never twice for the same rule', async () => {
		const service = fake({ rules: OUT_OF_DIGEST });
		const { result } = await run(workspace({ 'src/db.py': 'import sqlite3\n', 'src/other.py': 'y = 2\n', 'src/c.ts': 'export const c = 1;\n' }), [
			call('1', 'read_files', { files: [{ path: 'src/db.py' }] }),
			call('2', 'read_files', { files: [{ path: 'src/db.py' }] }),
			call('3', 'read_files', { files: [{ path: 'src/other.py' }] }),
			call('4', 'read_files', { files: [{ path: 'src/c.ts' }] }),
			{ text: 'done' },
		], { knowledge: { service } });
		const texts = toolTexts(result);
		assert.match(texts[0], /Rules for src\/db\.py \(Teenva knowledge\):\n\[SEC-INJ-001\][\s\S]*\[CC-ERR-003\]/);
		assert.doesNotMatch(texts[1], /Rules for/, 'the same file again');
		assert.doesNotMatch(texts[2], /Rules for/, 'both rules of *.py were already shown');
		assert.doesNotMatch(texts[3], /\[CC-ERR-003\]|\[SEC-INJ-001\]/);
		assert.match(texts[3], /\[DS-TYPE-006\]/, 'a ts file still gets the rule only it matches');
		const ids = texts.join('\n').match(/\[[A-Z]+-[A-Z]+-\d{3}\]/g) ?? [];
		assert.equal(new Set(ids).size, ids.length, 'no rule id appears twice in tool results');
		assert.equal(result.knowledge?.attaches, 2);
	});

	it('injects per-turn rules under their own heading, excluding what the digest already showed', async () => {
		const service = fake();
		const { requests, result } = await run(workspace(), [{ text: 'done' }], {
			knowledge: { service }, userMessage: 'Tighten the typescript types of the client library',
		});
		assert.equal(service.calls.query.length, 1);
		const query = service.calls.query[0];
		assert.equal(query.mode, 'push');
		assert.equal(query.phase, 'implement');
		assert.ok(query.excludeIds?.includes('SEC-INJ-001'), 'digest rules are excluded');
		assert.ok((query.tokenBudget ?? 0) <= 400);
		const system = requests[0].system;
		assert.match(system, /Rules that apply to this task \(Teenva knowledge\):\n\[DS-TYPE-006\]/);
		assert.ok(system.indexOf('Rules that apply to this task') > system.indexOf('Rule digest for this stack'));
		for (const request of requests) {
			assert.match(request.system, /Rules that apply to this task/, 'stable across the tool rounds');
		}
		assert.equal(result.knowledge?.turnBlocks, 1);
	});

	it('costs 0 tokens when the gate does not pass or nothing matches', async () => {
		const gated = fake({ rules: DEFAULT_RULES, gatePasses: false });
		const a = await run(workspace(), [{ text: 'done' }], { knowledge: { service: gated }, userMessage: 'Tighten the typescript types of the client' });
		assert.doesNotMatch(a.requests[0].system, /Rules that apply to this task/);
		assert.equal(a.result.knowledge?.turnBlocks, 0);
		const none = fake();
		const b = await run(workspace(), [{ text: 'done' }], { knowledge: { service: none }, userMessage: 'Rename the button label to Save' });
		assert.doesNotMatch(b.requests[0].system, /Rules that apply to this task/);
		// One-word replies never reach the service.
		const chat = fake();
		await run(workspace(), [{ text: 'done' }], { knowledge: { service: chat }, userMessage: 'thanks' });
		assert.equal(chat.calls.query.length, 0);
	});

	it('a violating edit gets a detector message with the rule id; an old finding the model did not write stays quiet', async () => {
		const service = fake({ rules: DEFAULT_RULES, detectors: [SQL_DETECTOR] });
		const before = 'import sqlite3\ncur.execute(f"SELECT 1 {y}")\nx = 1\n';
		const { result } = await run(workspace({ 'app.py': before }), [
			call('1', 'read_files', { files: [{ path: 'app.py' }] }),
			call('2', 'edit', { path: 'app.py', old: 'x = 1', new: 'x = 2' }),
			call('3', 'edit', { path: 'app.py', old: 'x = 2', new: 'cur.execute(f"SELECT * FROM t WHERE id = {x}")' }),
			{ text: 'done' },
		], { knowledge: { service } });
		const texts = toolTexts(result);
		assert.doesNotMatch(texts[1], /Knowledge check/, 'the old finding was there when the file was read');
		assert.match(texts[2], /Knowledge check: app\.py:3 \[SEC-INJ-001\] SQL is built with an f-string/);
		assert.equal(result.knowledge?.detectorFindings, 1);
	});

	it('appends the finish checklist once, marks what was shown, and never blocks the finish', async () => {
		const service = fake({ rules: WITH_UNATTACHED, detectors: [SQL_DETECTOR] });
		const { result } = await run(workspace({ 'app.py': 'x = 1\n' }), [
			call('1', 'read_files', { files: [{ path: 'app.py' }] }),
			call('2', 'edit', { path: 'app.py', old: 'x = 1', new: 'cur.execute(f"SELECT * FROM t WHERE id = {x}")' }),
			call('3', 'finish', { summary: 'Fixed it' }),
		], { knowledge: { service } });
		assert.equal(result.stopReason, 'finish');
		const final = result.finalText ?? '';
		assert.match(final, /Knowledge check \(advice only, finishing is not blocked\)/);
		assert.match(final, /\[SEC-INJ-001\] block app\.py:\d+ SQL is built with an f-string/);
		assert.match(final, /\[CC-ERR-003\] warn: Do not swallow errors \(shown\)/, 'the glob attach showed it when the file was read');
		assert.match(final, /\[CC-FUNC-007\] warn: No mutable default arguments \(not shown, see best_practices\)/, 'a must rule that applies to *.py and never made it into a tool result');
		assert.ok(final.split('\n').filter(line => line.trim()).length - 1 <= FINISH_CHECK_MAX_LINES + 1);
		assert.equal(result.knowledge?.checklistShown, 1);
		assert.equal(final.match(/Knowledge check \(advice only/g)?.length, 1);
	});

	it('rides on a refusal another guard sends anyway, once, and the retry finishes without a second checklist', async () => {
		const service = fake({ rules: OUT_OF_DIGEST });
		const { result } = await run(workspace({ 'app.py': 'x = 1\n', 'package.json': '{}' }), [
			call('1', 'read_files', { files: [{ path: 'app.py' }] }),
			call('2', 'edit', { path: 'app.py', old: 'x = 1', new: 'x = 2' }),
			call('3', 'finish', { summary: 'Done' }),
			call('4', 'finish', { summary: 'Done, really' }),
		], { knowledge: { service }, guards: { ...GUARDS_OFF, verify: true } });
		const all = toolTexts(result).join('\n');
		assert.match(all, /finish refused: /);
		assert.equal(all.match(/Knowledge check \(advice only/g)?.length, 1);
		assert.equal(result.stopReason, 'finish');
		assert.equal(result.knowledge?.checklistShown, 1);
	});

	it('keeps the ledger with the session so a resumed run does not show a rule again', async () => {
		const service = fake({ rules: OUT_OF_DIGEST });
		const host = workspace({ 'src/db.py': 'import sqlite3\n' });
		const first = await run(host, [call('1', 'read_files', { files: [{ path: 'src/db.py' }] }), { text: 'done' }], { knowledge: { service }, sessionId: 'S-ledger' });
		assert.match(toolTexts(first.result)[0], /Rules for src\/db\.py/);
		const saved = host.files.get(`${ROOT}/.teenva/sessions/S-ledger.knowledge.json`);
		assert.ok(saved, 'ledger written next to the history file');
		assert.match(saved, /SEC-INJ-001/);
		const second = await run(host, [call('1', 'read_files', { files: [{ path: 'src/db.py' }] }), { text: 'done' }], { knowledge: { service }, sessionId: 'S-ledger' });
		assert.doesNotMatch(toolTexts(second.result)[0], /Rules for/);
	});
});

describe('units', () => {
	it('classifies the phase from the task text', () => {
		assert.equal(classifyPhase('Review this pull request for problems'), 'review');
		assert.equal(classifyPhase('Refactor the loader into smaller functions'), 'refactor');
		assert.equal(classifyPhase('The login crashes with a traceback'), 'debug');
		assert.equal(classifyPhase('Propose a design for the new queue'), 'plan');
		assert.equal(classifyPhase('Add a retry option to the client'), 'implement');
		assert.equal(classifyPhase('Add a retry option to the client', 'Plan'), 'plan');
		assert.equal(shouldQueryTurn('ok'), false);
		assert.equal(shouldQueryTurn('thanks a lot'), false);
		assert.equal(shouldQueryTurn('/compact'), false);
		assert.equal(shouldQueryTurn('Add a retry option to the client'), true);
	});

	it('shares one budget with pre-retrieval: pre-retrieval first, knowledge gets the remainder, floor reserved', () => {
		const large = knowledgeBudgets(128_000);
		assert.equal(turnRoom(large, 128_000, 6_000), 400);
		const small = knowledgeBudgets(8_192);
		assert.equal(turnRoom(small, 8_192, 0), small.turn);
		// Large preTokens still leave the floor (and enough for MIN_ROOM_TOKENS).
		assert.ok(turnRoom(small, 8_192, 1_200) >= MIN_TURN_FLOOR);
		assert.ok(turnRoom(small, 8_192, 1_200) >= MIN_ROOM_TOKENS);
		assert.equal(turnRoom(small, 8_192, 50_000), Math.min(small.turn, MIN_TURN_FLOOR));
		const passed = (text: string): KnowledgeResult => ({ text, rules: [], classification: 'task', gate: { passed: true, reason: 'ok' }, origin: 'local', tookMs: 0, packHash: 'x' });
		const lines = '[A-ONE-001] MUST (warn): first rule\n[B-TWO-002] MUST (warn): second rule\n[C-THREE-003] MUST (warn): third rule';
		assert.deepEqual(renderTurnBlock(passed(lines), small.turn, 1).ruleIds, ['A-ONE-001'], 'a small window gets one rule');
		assert.ok(renderTurnBlock(passed(lines), turnRoom(small, 8_192, 1_200), 1).ruleIds.length >= 1, 'floor leaves room for a rule');
		assert.deepEqual(renderTurnBlock(passed(lines), 400, 4).ruleIds, ['A-ONE-001', 'B-TWO-002', 'C-THREE-003']);
		assert.deepEqual(renderTurnBlock(passed(lines), 400, 4, new Set(['A-ONE-001'])).ruleIds, ['B-TWO-002', 'C-THREE-003']);
		const blocked: KnowledgeResult = { ...passed(lines), gate: { passed: false, reason: 'weak' } };
		assert.equal(renderTurnBlock(blocked, 400, 4).text, '');
		assert.ok(renderTurnBlock(passed(lines), 400, 4).text.startsWith(TURN_HEADER));
	});

	it('parent profile tool lists include best_practices', () => {
		assert.ok(definitionsNamed(['search', 'best_practices']).some(tool => tool.name === BEST_PRACTICES_TOOL));
	});

	it('does not wait longer than its cap for a slow service', async () => {
		const service = fake({ rules: DEFAULT_RULES, queryDelayMs: 400 });
		const started = Date.now();
		const handle = startTurnQuery({ service, stack: FAKE_STACK, ledger: new RulesLedger(), budgets: knowledgeBudgets(128_000), waitMs: 40 }, { task: 'Tighten the typescript types of the client' });
		assert.equal(await handle.result(), undefined);
		assert.ok(Date.now() - started < 300);
	});

	it('a failing service is silent', async () => {
		const service = fake();
		service.query = async () => {
			throw new ModelError('boom', 'retryable');
		};
		const handle = startTurnQuery({ service, stack: FAKE_STACK, ledger: new RulesLedger(), budgets: knowledgeBudgets(128_000) }, { task: 'Tighten the typescript types of the client' });
		assert.equal(await handle.result(), undefined);
		service.digest = () => {
			throw new Error('boom');
		};
		const block = buildSystemKnowledge({ service, stack: FAKE_STACK, window: 128_000, hasTool: false });
		assert.equal(block.text, KNOWLEDGE_PROTOCOL_NO_TOOL);
	});

	it('never attaches to binary, generated, lock, minified or ignored files, nor to huge ones', () => {
		for (const bad of ['logo.png', 'node_modules/x/index.js', 'dist/app.js', 'package-lock.json', 'app.min.js', '../outside.py', '/abs/file.py', 'build/out.py', 'model.onnx']) {
			assert.equal(attachableFile(bad), false, bad);
		}
		assert.equal(attachableFile('src/app.py'), true);
		assert.equal(attachableFile('src/generated/app.py', new Set(['generated'])), false);
		const service = fake();
		const ledger = new RulesLedger();
		const text = attachGuidance({ service, ledger, stack: FAKE_STACK, budgets: knowledgeBudgets(128_000), files: ['big.py', 'logo.png'], sizeOf: file => (file === 'big.py' ? 5_000_000 : 10) });
		assert.equal(text, '');
		assert.deepEqual(service.calls.forFile, []);
	});

	it('attach respects 2 rules and about 300 tokens, and records the ledger', () => {
		const service = fake({ rules: [...DEFAULT_RULES, { id: 'X-ONE-001', title: 't', text: 'x'.repeat(600), globs: ['**/*.py'] }] });
		const ledger = new RulesLedger();
		const text = attachGuidance({ service, ledger, stack: FAKE_STACK, budgets: knowledgeBudgets(128_000), files: ['a.py'] });
		assert.ok(approxTokens(text) <= 310, `${approxTokens(text)} tokens`);
		assert.equal((text.match(/\[[A-Z]+-[A-Z]+-\d{3}\]/g) ?? []).length, 2);
		assert.equal(ledger.shown('SEC-INJ-001'), true);
		assert.equal(ledger.shownVia('SEC-INJ-001'), 'attach');
	});

	it('the ledger round-trips through JSON', () => {
		const ledger = new RulesLedger();
		ledger.nextTurn();
		ledger.recordShown(['A-B-001'], 'digest');
		ledger.recordShown(['C-D-002'], 'tool');
		ledger.recordChanged('src/a.ts');
		ledger.counters.checklistShown = 1;
		const copy = RulesLedger.fromJSON(JSON.parse(JSON.stringify(ledger)));
		assert.deepEqual(copy.shownIds(), ['A-B-001', 'C-D-002']);
		assert.equal(copy.shownVia('C-D-002'), 'tool');
		assert.deepEqual(copy.changedFiles(), ['src/a.ts']);
		assert.equal(copy.counters.checklistShown, 1);
		assert.equal(RulesLedger.fromJSON('garbage').shownIds().length, 0);
	});

	it('the checklist is at most 12 lines, block first, and says what was shown', () => {
		const many = Array.from({ length: 30 }, (_, index) => ({ id: `R-RULE-${String(index).padStart(3, '0')}`, title: `Rule number ${index}`, text: 'x', severity: (index % 3 === 0 ? 'block' : 'warn') as 'block' | 'warn', globs: ['**/*.ts'] }));
		const service = fake({ rules: many });
		const ledger = new RulesLedger();
		ledger.recordShown(['R-RULE-003'], 'turn');
		const checklist = buildFinishChecklist({ service, ledger, stack: FAKE_STACK, changedFiles: ['src/a.ts'], findings: [], tool: 'best_practices' });
		assert.ok(checklist);
		const lines = checklist.text.split('\n');
		assert.ok(lines.length <= FINISH_CHECK_MAX_LINES, `${lines.length} lines`);
		assert.match(lines[1], /block/);
		assert.match(checklist.text, /R-RULE-003\] block: Rule number 3 \(shown\)/);
		assert.match(checklist.text, /not shown, see best_practices/);
		assert.equal(buildFinishChecklist({ service: fake({ rules: [] }), ledger, stack: FAKE_STACK, changedFiles: ['a.ts'], findings: [] }), undefined);
	});

	it('the session is inert with mode off or without a service', async () => {
		const off = new KnowledgeSession({ workspaceRoot: ROOT, mode: 'off', service: fake() });
		await off.refresh();
		assert.equal(off.active, false);
		assert.equal(off.systemBlock(), '');
		assert.equal(await off.afterTool({ toolName: 'read_files', paths: ['/repo/a.py'], failed: false }), '');
		const none = new KnowledgeSession({ workspaceRoot: ROOT, mode: 'on' });
		assert.equal(none.active, false);
		assert.equal(none.finishChecklist(), undefined);
	});

	it('learns which rules a best_practices call showed and switches the protocol variant', async () => {
		const service = fake();
		const session = new KnowledgeSession({ workspaceRoot: ROOT, service, mode: 'on', hasTool: false, stackInputs: async () => ({ files: [], manifests: {}, signature: 's1' }) });
		await session.refresh();
		assert.doesNotMatch(session.systemBlock(), /best_practices/);
		session.setHasTool(true);
		await session.refresh(true);
		assert.match(session.systemBlock(), /call best_practices/);
		assert.equal(service.calls.detectStack, 1, 'a tool change does not re-detect the stack');
		await session.afterTool({ toolName: 'best_practices', paths: [], failed: false, output: '[DS-TYPE-006] MUST (warn): no any' });
		assert.equal(session.ledger.shownVia('DS-TYPE-006'), 'tool');
	});

	it('refreshes the digest only when a manifest changes', async () => {
		const service = fake();
		let signature = 'v1';
		const session = new KnowledgeSession({ workspaceRoot: ROOT, service, hasTool: true, stackInputs: async () => ({ files: ['a.py'], manifests: {}, signature }) });
		await session.refresh();
		await session.refresh(true);
		assert.equal(service.calls.digest, 1);
		signature = 'v2';
		await session.refresh(true);
		assert.equal(service.calls.digest, 2);
	});
});
