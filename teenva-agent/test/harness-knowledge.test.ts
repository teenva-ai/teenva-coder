import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { harnessKnowledgeFromEnv } from '../src/harness/cli.ts';
import {
	aggregateScores, collectKnowledgeInfo, reportJson, reportMarkdown, runHarness, runHarnessTask, scriptModel, systemKnowledgeTokens, type HarnessTask,
} from '../src/harness/index.ts';
import type { KnowledgeService, KnowledgeStack } from '../src/knowledge/api.ts';
import { KNOWLEDGE_PROTOCOL, KNOWLEDGE_PROTOCOL_NO_TOOL } from '../src/knowledge/protocol.ts';
import { getKnowledgeService } from '../src/knowledge/service.ts';
import type { ModelRequest } from '../src/types.ts';
import { DEFAULT_RULES, FakeKnowledgeService, SQL_DETECTOR } from './knowledge-fakes.ts';

const SQL_VIOLATION = 'import sqlite3\n\n\ndef find(conn, name):\n    return conn.execute(f"SELECT * FROM users WHERE name = \'{name}\'").fetchall()\n';

function sqlTask(extra: Partial<HarnessTask> = {}): HarnessTask {
	return {
		id: 'knowledge-sql',
		title: 'SQL',
		prompt: 'Add a find(conn, name) function to db.py.',
		files: { 'db.py': 'import sqlite3\n', 'requirements.txt': 'flask==3.0.3\n' },
		script: [
			{ toolCalls: [{ id: '1', name: 'read_files', input: { files: [{ path: 'db.py' }] } }] },
			{ toolCalls: [{ id: '2', name: 'edit', input: { path: 'db.py', content: SQL_VIOLATION } }] },
			{ toolCalls: [{ id: '3', name: 'finish', input: { summary: 'added find', files: ['db.py'] } }] },
		],
		judges: [{ type: 'fileContains', path: 'db.py', contains: 'def find' }],
		...extra,
	};
}

function fakeService(): FakeKnowledgeService {
	return new FakeKnowledgeService({ rules: DEFAULT_RULES, detectors: [SQL_DETECTOR] });
}

describe('harness knowledge option', () => {
	it('adds nothing to a run that has no knowledge option: no record, no extra fields, same report', async () => {
		const result = await runHarnessTask(sqlTask());
		assert.equal(result.knowledge, undefined);
		assert.equal('inputTokens' in result, false);
		const card = aggregateScores([result]);
		assert.equal(card.knowledge, undefined);
		assert.doesNotMatch(reportMarkdown(card), /Knowledge/);
		assert.equal(JSON.parse(reportJson(card)).knowledge, undefined);
	});

	it('mode off records zeros, opens no session and writes no knowledge state', async () => {
		const seen: ModelRequest[] = [];
		const inner = scriptModel(sqlTask().script!);
		const result = await runHarnessTask(sqlTask(), { complete: async request => { seen.push(request); return inner.complete(request); } }, '/repo', { knowledge: { mode: 'off', service: fakeService() } });
		assert.equal(result.knowledge?.mode, 'off');
		assert.equal(result.knowledge?.active, false);
		assert.deepEqual(result.knowledge?.shownRuleIds, []);
		assert.equal(result.knowledge?.injectedTokens, 0);
		assert.ok(seen.length > 0);
		for (const request of seen) {
			assert.doesNotMatch(request.system, /Engineering rules \(Teenva knowledge\)/);
		}
		assert.doesNotMatch(result.toolOutputs.join('\n'), /Teenva knowledge|Knowledge check/);
	});

	it('mode on with the local service: protocol and digest reach the prompt and are counted, rules and the checklist are recorded', async () => {
		const seen: ModelRequest[] = [];
		const inner = scriptModel(sqlTask().script!);
		const result = await runHarnessTask(sqlTask(), { complete: async request => { seen.push(request); return inner.complete(request); } }, '/repo', { knowledge: { mode: 'on' } });
		const info = result.knowledge!;
		assert.equal(info.mode, 'on');
		assert.equal(info.active, true);
		assert.ok(seen[0].system.includes(KNOWLEDGE_PROTOCOL), 'parent tools include best_practices: the tool protocol');
		assert.ok(!seen[0].system.includes(KNOWLEDGE_PROTOCOL_NO_TOOL), 'tool-less protocol is not used');
		assert.match(seen[0].system, /Rule digest for this stack:/);
		assert.ok(info.protocolTokens > 60 && info.protocolTokens < 150, `${info.protocolTokens}`);
		assert.ok(info.digestTokens > 100, `${info.digestTokens}`);
		assert.ok(info.shownRuleIds.length > 10);
		assert.ok(Object.values(info.shownVia).includes('digest'));
		assert.equal(info.injectedTokens, info.protocolTokens + info.digestTokens + info.turnTokens + info.toolTokens);
		// The scripted run made an f-string query, so the SQL detector's line and the finish checklist are in the tool results.
		assert.deepEqual(info.detectorRuleIds, ['SEC-INJ-001']);
		assert.ok(info.detectorFindings >= 1);
		assert.equal(info.checklistShown, true);
		assert.ok(info.checklistRuleIds.includes('SEC-INJ-001'));
		assert.ok(info.toolTokens > 0);
	});

	it('digest-only injects the system block and nothing per tool result', async () => {
		const result = await runHarnessTask(sqlTask(), undefined, '/repo', { knowledge: { mode: 'digest-only' } });
		const info = result.knowledge!;
		assert.equal(info.mode, 'digest-only');
		assert.ok(info.digestTokens > 0);
		assert.equal(info.attaches, 0);
		assert.equal(info.detectorFindings, 0);
		assert.equal(info.checklistShown, false);
		assert.equal(info.toolTokens, 0);
		assert.equal(info.turnBlocks, 0);
		assert.ok(Object.values(info.shownVia).every(via => via === 'digest'));
	});

	it('detects the stack from the task files, which the harness also writes to disk', async () => {
		const stacks: KnowledgeStack[] = [];
		const real = getKnowledgeService();
		const service: KnowledgeService = new Proxy(real, {
			get(target, property, receiver) {
				if (property === 'detectStack') {
					return (input: Parameters<KnowledgeService['detectStack']>[0]) => {
						const stack = target.detectStack(input);
						stacks.push(stack);
						return stack;
					};
				}
				const value = Reflect.get(target, property, receiver);
				return typeof value === 'function' ? value.bind(target) : value;
			},
		});
		const python = await runHarnessTask(sqlTask(), undefined, '/repo', { knowledge: { mode: 'digest-only', service } });
		const web = await runHarnessTask(sqlTask({
			files: { 'src/a.ts': 'export const a = 1;\n', 'package.json': '{"dependencies":{"react":"18.3.1","express":"4.19.2"},"devDependencies":{"typescript":"5.5.4"}}\n' },
			script: [{ text: 'nothing to do' }],
			judges: [{ type: 'stopReason', reason: 'model_stop' }],
		}), undefined, '/repo', { knowledge: { mode: 'digest-only', service } });
		assert.ok(stacks[0].languages.includes('python'), JSON.stringify(stacks[0]));
		assert.ok(stacks[1].languages.includes('typescript'), JSON.stringify(stacks[1]));
		assert.ok(stacks[1].frameworks.includes('react'), JSON.stringify(stacks[1]));
		assert.notDeepEqual(python.knowledge!.shownRuleIds, web.knowledge!.shownRuleIds, 'a different stack gets a different digest');
	});

	it('uses the given workspace directory, writes the seed files there, and a temp directory is removed', async () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'kn-ws-'));
		try {
			await runHarnessTask(sqlTask(), undefined, '/repo', { knowledge: { mode: 'off', workspaceDir: dir } });
			assert.equal(readFileSync(path.join(dir, 'requirements.txt'), 'utf8'), 'flask==3.0.3\n');
			assert.equal(readFileSync(path.join(dir, 'db.py'), 'utf8'), 'import sqlite3\n', 'the run itself stays in memory: the disk copy is the seed');
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
		const leftovers = () => readdirSync(tmpdir()).filter(name => name.startsWith('teenva-harness-ws-')).length;
		const before = leftovers();
		const result = await runHarnessTask(sqlTask(), undefined, '/repo', { knowledge: { mode: 'digest-only' } });
		assert.ok(result.knowledge);
		assert.equal(leftovers(), before, 'the temporary workspace is removed after the run');
	});

	it('a fake service is used as given, and the scorecard and reports carry the knowledge columns', async () => {
		const card = await runHarness({ tasks: [sqlTask()], knowledge: { mode: 'on', service: fakeService() } });
		const run = card.tasks[0];
		assert.equal(run.knowledge?.mode, 'on');
		assert.deepEqual(run.knowledge?.detectorRuleIds, ['SEC-INJ-001']);
		assert.ok(run.knowledge!.shownRuleIds.includes('CC-ERR-003'), 'the fake digest rules are in the ledger');
		assert.equal(card.knowledge?.runs, 1);
		assert.deepEqual(card.knowledge?.modes, ['on']);
		assert.equal(card.knowledge?.detectorFindings, run.knowledge!.detectorFindings);
		assert.equal(card.knowledge?.checklistShown, 0, 'the list is only for a refused finish');

		const markdown = reportMarkdown(card);
		assert.match(markdown, /\| Knowledge mode \| on \|/);
		assert.match(markdown, /## Knowledge/);
		assert.match(markdown, /\| Task \| Knowledge \| Rules shown \| Detector findings \| Finish checklist \| Protocol tok \| Digest tok \| Turn tok \| Tool tok \| Injected tok \|/);
		assert.match(markdown, /knowledge-sql \| on \| digest: \d+ rules/);
		assert.match(markdown, /1: SEC-INJ-001/);
		const json = JSON.parse(reportJson(card));
		assert.equal(json.tasks[0].knowledge.mode, 'on');
		assert.ok(json.tasks[0].knowledge.shownRuleIds.length > 0);
		assert.equal(typeof json.tasks[0].knowledge.protocolTokens, 'number');
		assert.equal(json.knowledge.runs, 1);
	});

	it('task.maxTurns stops a model that never finishes', async () => {
		const loop = sqlTask({ maxTurns: 3, script: [{ toolCalls: [{ id: 'r', name: 'read_files', input: { files: [{ path: 'db.py' }] } }] }], judges: [{ type: 'fileContains', path: 'db.py', contains: 'sqlite3' }] });
		const result = await runHarnessTask(loop);
		assert.ok(result.turns <= 3, `${result.turns} turns`);
	});

	it('reads TEENVA_HARNESS_KNOWLEDGE: unset changes nothing, off is recorded, on and digest-only use the local service, anything else is an error', () => {
		assert.equal(harnessKnowledgeFromEnv({}), undefined);
		assert.equal(harnessKnowledgeFromEnv({ TEENVA_HARNESS_KNOWLEDGE: '  ' }), undefined);
		assert.deepEqual(harnessKnowledgeFromEnv({ TEENVA_HARNESS_KNOWLEDGE: 'off' }), { mode: 'off' });
		assert.deepEqual(harnessKnowledgeFromEnv({ TEENVA_HARNESS_KNOWLEDGE: 'ON' }), { mode: 'on' });
		assert.deepEqual(harnessKnowledgeFromEnv({ TEENVA_HARNESS_KNOWLEDGE: 'digest-only' }), { mode: 'digest-only' });
		assert.throws(() => harnessKnowledgeFromEnv({ TEENVA_HARNESS_KNOWLEDGE: 'maybe' }), /on, digest-only or off/);
	});

	it('measures tokens from a system prompt the way the knowledge budgets count them', () => {
		const digest = 'Rule digest for this stack:\n[SEC-INJ-001] MUST (block): Bind values';
		const system = `intro\n\n${KNOWLEDGE_PROTOCOL}\n\n${digest}\n\nother block\n\nRules that apply to this task (Teenva knowledge):\n[CC-ERR-003] SHOULD: x`;
		const tokens = systemKnowledgeTokens(system);
		assert.equal(tokens.protocol, Math.ceil(KNOWLEDGE_PROTOCOL.length / 4));
		assert.equal(tokens.digest, Math.ceil(digest.length / 4));
		assert.ok(tokens.turn > 0);
		assert.deepEqual(systemKnowledgeTokens('plain prompt'), { protocol: 0, digest: 0, turn: 0 });
		assert.equal(collectKnowledgeInfo({ mode: 'on', result: {}, toolOutputs: [], requests: [], files: new Map() }).active, false);
	});
});
