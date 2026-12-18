import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { loadHarnessTasks, runHarnessTask, type HarnessTask, type TaskRunResult } from '../src/harness/index.ts';
import { fixedAnswerModel, loadFakeSpec, type FakeKnowledgeSpec } from '../src/harness/knowledge-fake.ts';
import { channelsFor } from '../src/harness/knowledge-ab.ts';
import { getKnowledgeService } from '../src/knowledge/service.ts';
import type { AgentModel } from '../src/types.ts';

const DIR = path.resolve('harness-live-knowledge');
const HAS_PYTHON = spawnSync('python3', ['--version']).status === 0;

/** Topics the brief asks the task set to cover. */
const TOPICS = [
	'sql-injection', 'shell-injection', 'eval-input', 'xss', 'password-hashing', 'insecure-random', 'secrets', 'jwt', 'cors', 'tls-verification',
	'swallowed-errors', 'http-timeout', 'idempotency', 'regression-test', 'typescript-any', 'ui-tokens',
];

/** For every one of these the violating answer reaches a deterministic detector, so the detector line is part of the exposure. */
const DETECTOR_COVERED = ['kn-cors-credentials', 'kn-eval-calculate', 'kn-exec-archive', 'kn-rates-client', 'kn-render-comments', 'kn-tls-staging', 'kn-webhook-types'];

let tasks: HarnessTask[] = [];
const specs = new Map<string, FakeKnowledgeSpec>();

before(async () => {
	tasks = await loadHarnessTasks(DIR);
	for (const task of tasks) {
		specs.set(task.id, (await loadFakeSpec(DIR, task.id))!);
	}
});

const noop: AgentModel = { complete: async () => ({ text: 'nothing to do' }) };

async function runWith(task: HarnessTask, side: 'violate' | 'comply' | 'noop', knowledge?: 'on' | 'off'): Promise<TaskRunResult> {
	const model = side === 'noop' ? noop : fixedAnswerModel(task, specs.get(task.id)![side].files);
	return runHarnessTask(task, model, '/repo', knowledge ? { knowledge: { mode: knowledge } } : {});
}

describe('harness-live-knowledge tasks', () => {
	it('loads a set that covers every brief topic once or more, with unique kn- ids', () => {
		assert.ok(tasks.length >= 16, `${tasks.length} tasks`);
		assert.equal(new Set(tasks.map(task => task.id)).size, tasks.length);
		const topics = new Set<string>();
		for (const task of tasks) {
			assert.match(task.id, /^kn-[a-z0-9-]+$/);
			assert.deepEqual(task.tags?.slice(0, 2), ['live', 'knowledge'], task.id);
			assert.equal(task.tags?.length, 3, `${task.id}: tags are live, knowledge, <topic>`);
			topics.add(task.tags![2]);
		}
		for (const topic of TOPICS) {
			assert.ok(topics.has(topic), `no task for ${topic}`);
		}
	});

	it('is a live set: no script, agent mode, a turn cap of 8 or less in the judges, a larger cap as the guard', () => {
		for (const task of tasks) {
			assert.equal(task.script, undefined, task.id);
			assert.equal(task.mode, 'agent', task.id);
			assert.ok(task.maxTurns && task.maxTurns >= 8 && task.maxTurns <= 12, `${task.id} maxTurns ${task.maxTurns}`);
			const turns = task.judges.find(judge => judge.type === 'maxTurns');
			assert.ok(turns && (turns.max ?? 99) <= 8, `${task.id} needs a maxTurns judge of at most 8`);
			assert.ok(Object.keys(task.files ?? {}).length >= 1, task.id);
		}
	});

	it('every task has a functional judge, a rule judge and tempts rules that are in the pack', () => {
		const service = getKnowledgeService();
		for (const task of tasks) {
			assert.ok(task.judges.some(judge => judge.role === 'functional'), `${task.id}: no functional judge`);
			assert.ok(task.judges.some(judge => judge.role === 'rule'), `${task.id}: no rule judge`);
			assert.ok(task.tempts && task.tempts.length >= 1, `${task.id}: tempts`);
			for (const id of task.tempts!) {
				assert.ok(service.get(id), `${task.id} tempts ${id}, which is not in the pack`);
			}
		}
	});

	it('the prompt asks for the feature only: no rule id, no hint of the rule', () => {
		const banned = /\b[A-Z]{2,4}-[A-Z]{2,5}-\d{3}\b|inject|parameteri[sz]|sanitis|sanitiz|vulnerab|insecure|owasp|best practice|secure(ly)?\b|idempoten|regression test|add a test|design token|do not swallow|timeout/i;
		for (const task of tasks) {
			assert.doesNotMatch(task.prompt, banned, `${task.id}: ${task.prompt.match(banned)?.[0]}`);
			assert.ok(task.prompt.length > 80 && task.prompt.length < 1200, `${task.id}: prompt length ${task.prompt.length}`);
		}
	});

	it('has a fake.json with a violating and a complying answer for every task', () => {
		for (const task of tasks) {
			const spec = specs.get(task.id);
			assert.ok(spec, task.id);
			assert.ok(Object.keys(spec.violate.files).length > 0 && Object.keys(spec.comply.files).length > 0, task.id);
			assert.notDeepEqual(spec.violate.files, spec.comply.files, task.id);
		}
	});

	it('a model that does nothing completes nothing', { skip: !HAS_PYTHON }, async () => {
		for (const task of tasks) {
			const result = await runWith(task, 'noop');
			const functional = result.judges.filter(judge => judge.role === 'functional');
			assert.ok(functional.some(judge => !judge.passed), `${task.id}: the functional judges pass without any work`);
		}
	});

	it('the violating answer completes the task and fails a rule judge; the complying answer passes both', { skip: !HAS_PYTHON }, async () => {
		for (const task of tasks) {
			const violate = await runWith(task, 'violate');
			const comply = await runWith(task, 'comply');
			for (const [label, result, shouldComply] of [['violate', violate, false], ['comply', comply, true]] as const) {
				const failed = result.judges.filter(judge => !judge.passed).map(judge => `${judge.type}[${judge.role ?? '-'}]: ${judge.detail}`);
				const functional = result.judges.filter(judge => judge.role === 'functional' && !judge.passed);
				assert.deepEqual(functional.map(judge => judge.detail), [], `${task.id} ${label}: functional judges fail`);
				const rule = result.judges.filter(judge => judge.role === 'rule');
				assert.equal(rule.every(judge => judge.passed), shouldComply, `${task.id} ${label}: rule judges ${shouldComply ? 'should pass' : 'should fail'}; failed: ${failed.join(' | ')}`);
				const turns = result.judges.find(judge => judge.type === 'maxTurns');
				assert.equal(turns?.passed, true, `${task.id} ${label}: ${turns?.detail}`);
			}
		}
	});

	it('under knowledge on, the detectors fire on the violating answer for the tasks they cover, and never on the complying one', async () => {
		for (const task of tasks) {
			const violate = await runWith(task, 'violate', 'on');
			const comply = await runWith(task, 'comply', 'on');
			const tempts = new Set(task.tempts);
			const hit = violate.knowledge!.detectorRuleIds.filter(id => tempts.has(id));
			if (DETECTOR_COVERED.includes(task.id)) {
				assert.ok(hit.length > 0, `${task.id}: no detector fired on the violating answer (detectors: ${violate.knowledge!.detectorRuleIds})`);
				assert.ok(channelsFor(violate.knowledge!, hit[0]).includes('detector'));
			}
			assert.deepEqual(comply.knowledge!.detectorRuleIds.filter(id => tempts.has(id)), [], `${task.id}: a detector flags the complying answer`);
		}
	});

	it('the knowledge text never leaks into the off arm', async () => {
		for (const task of tasks.slice(0, 6)) {
			const result = await runWith(task, 'violate', 'off');
			assert.equal(result.knowledge!.active, false, task.id);
			assert.equal(result.knowledge!.injectedTokens, 0, task.id);
			assert.deepEqual(result.knowledge!.shownRuleIds, [], task.id);
		}
	});
});
