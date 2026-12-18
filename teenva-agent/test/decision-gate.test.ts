import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import {
	classifyToolStep,
	evaluateDecisionGate,
	exportSuccessfulTraces,
	tracesToJsonl,
	writeDecisionGateArtifacts,
	type HarnessScorecard,
	type TaskRunResult,
	type ToolStep,
} from '../src/harness/index.ts';

function step(name: string, input: unknown = {}, success = true): ToolStep {
	return { name, input, success, output: `${name} ok` };
}

function taskResult(partial: Partial<TaskRunResult> & Pick<TaskRunResult, 'task' | 'passed'>): TaskRunResult {
	return {
		judges: [],
		stopReason: 'finish',
		latencyMs: 1,
		turns: 1,
		toolsUsed: [],
		filesTouched: [],
		commands: [],
		toolOutputs: [],
		toolSequence: [],
		failureLabels: [],
		driver: 'live',
		...partial,
	};
}

function scorecard(partial: Partial<HarnessScorecard> & Pick<HarnessScorecard, 'passed' | 'total' | 'passRate' | 'tasks'>): HarnessScorecard {
	return {
		generatedAt: '2026-03-18T00:00:00.000Z',
		driver: 'live',
		multiFileRate: 0,
		refuseRate: 0,
		testPassRate: 0,
		failureCounts: {},
		...partial,
	};
}

describe('decision gate (P0-C.7.F2)', () => {
	const dirs: string[] = [];
	after(() => {
		for (const dir of dirs) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('classifies read/edit/verify/finish steps', () => {
		assert.equal(classifyToolStep(step('read_files', { files: [{ path: 'a.ts' }] })), 'read');
		assert.equal(classifyToolStep(step('edit', { path: 'a.ts', old: 'a', new: 'b' })), 'edit');
		assert.equal(classifyToolStep(step('run_terminal', { command: 'npm test' })), 'verify');
		assert.equal(classifyToolStep(step('run_terminal', { command: 'mkdir -p demo-output' })), 'other');
		assert.equal(classifyToolStep(step('get_errors', { paths: ['a.ts'] })), 'verify');
		assert.equal(classifyToolStep(step('finish', { summary: 'done' })), 'finish');
		assert.equal(classifyToolStep(step('browser', { action: 'snapshot' })), 'other');
	});

	it('passes the gate when live pass rate meets the threshold', () => {
		const card = scorecard({
			passed: 8,
			total: 10,
			passRate: 0.8,
			tasks: [],
			failureCounts: { bad_edit: 2 },
		});
		const verdict = evaluateDecisionGate(card);
		assert.equal(verdict.ok, true);
		assert.equal(verdict.belowThreshold, false);
		assert.equal(verdict.recommendStrongerModel, false);
		assert.equal(verdict.fixAgentFirst, false);
	});

	it('recommends fixing the agent when no_verification still dominates', () => {
		const card = scorecard({
			passed: 4,
			total: 10,
			passRate: 0.4,
			tasks: [],
			failureCounts: { no_verification: 5, bad_edit: 1 },
		});
		const verdict = evaluateDecisionGate(card);
		assert.equal(verdict.belowThreshold, true);
		assert.equal(verdict.fixAgentFirst, true);
		assert.equal(verdict.recommendStrongerModel, false);
		assert.match(verdict.reasons.join(' '), /fix the agent/);
	});

	it('recommends a stronger model when loop labels are low and pass is below threshold', () => {
		const card = scorecard({
			passed: 5,
			total: 10,
			passRate: 0.5,
			tasks: [],
			failureCounts: { bad_edit: 4, wrong_file: 1 },
		});
		const verdict = evaluateDecisionGate(card);
		assert.equal(verdict.fixAgentFirst, false);
		assert.equal(verdict.recommendStrongerModel, true);
		assert.match(verdict.reasons.join(' '), /stronger candidate model/);
	});

	it('exports successful read/edit/verify/finish traces as JSONL', async () => {
		const card = scorecard({
			passed: 1,
			total: 2,
			passRate: 0.5,
			failureCounts: { no_verification: 1 },
			tasks: [
				taskResult({
					task: { id: 'ok', title: 'ok', prompt: 'ok', judges: [] },
					passed: true,
					toolSequence: [
						step('read_files', { files: [{ path: 'a.ts' }] }),
						step('edit', { path: 'a.ts', old: '1', new: '2' }),
						step('run_terminal', { command: 'npm test' }),
						step('finish', { summary: 'done' }),
						step('browser', { action: 'open' }),
					],
				}),
				taskResult({
					task: { id: 'fail', title: 'fail', prompt: 'fail', judges: [] },
					passed: false,
					toolSequence: [step('edit', { path: 'b.ts', old: 'x', new: 'y' })],
				}),
			],
		});
		const lines = exportSuccessfulTraces(card);
		assert.equal(lines.length, 4);
		assert.deepEqual(lines.map(line => line.kind), ['read', 'edit', 'verify', 'finish']);
		assert.ok(lines.every(line => line.taskId === 'ok'));

		const dir = mkdtempSync(path.join(tmpdir(), 'decision-gate-'));
		dirs.push(dir);
		const written = await writeDecisionGateArtifacts(card, dir);
		assert.equal(written.traceCount, 4);
		assert.equal(written.verdict.recommendStrongerModel, false);
		assert.equal(written.verdict.fixAgentFirst, true);
		const jsonl = readFileSync(written.tracesPath, 'utf8');
		assert.equal(jsonl, tracesToJsonl(lines));
		assert.equal(jsonl.trim().split('\n').length, 4);
	});
});
