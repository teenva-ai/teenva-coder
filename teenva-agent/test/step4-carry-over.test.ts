import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { ACTIVITY_MAX_AGE_MS, activityDraft, appendActivity, cleanupActivityLogs, readActivityLog } from '../src/activity-log.ts';
import { workspaceSessionsDir } from '../src/workspace-state.ts';
import { TaskState } from '../src/agent-memory/task-state.ts';
import { asksHowWorkWasDone, carryFromSnapshot, fileHash, formatCarryOver, validityOf } from '../src/carry-over.ts';

const roots: string[] = [];
after(() => {
	for (const root of roots) {
		rmSync(root, { recursive: true, force: true });
	}
});

describe('carry-over', () => {
	it('keeps the short answer and written paths when the task is archived', () => {
		const task = new TaskState();
		task.begin('Analyze the shipping flow and report the stock check.');
		task.recordTurnEnd('shipOrder checks stock in src/shipping/shipments.ts before shipping.', ['src/shipping/shipments.ts'], [{ path: 'src/shipping/shipments.ts', hash: 'abc' }]);
		task.begin('Design a new billing export which writes invoices for the finance team. Use a separate schema. Include a download page for the exported file on the admin site. Keep older invoices readable.');
		assert.equal(task.lastAnswer, '');
		assert.match(task.carryAnswer().answer, /shipOrder checks stock/);
		assert.deepEqual(task.carryAnswer().written, ['src/shipping/shipments.ts']);
		const copy = new TaskState();
		copy.restore(JSON.parse(JSON.stringify(task.snapshot())));
		assert.match(copy.carryAnswer().answer, /shipments\.ts/);
	});

	it('marks leftover todos on a finished turn and keeps them on a cancelled turn', () => {
		const task = new TaskState();
		task.begin('Finish the report');
		task.setSteps({ todoList: [{ id: 1, title: 'Write the summary', status: 'in-progress' }, { id: 2, title: 'Done item', status: 'completed' }] });
		assert.deepEqual(task.markLeftoverTodos('abort'), []);
		assert.equal(task.steps[0].status, 'in-progress');
		assert.deepEqual(task.markLeftoverTodos('end'), ['Write the summary']);
		assert.equal(task.steps[0].status, 'leftover');
		const text = formatCarryOver({ answer: 'Done.', written: [], valid: [], stale: [], leftover: task.leftoverTodos, resumeLeftover: false });
		assert.match(text, /Do not resume them unless the user asks/);
	});

	it('keeps plans and guesses out of findings and names the file', () => {
		const task = new TaskState();
		task.begin('Find the stock bug');
		task.capture('Need to check src/stock/stock.ts next. The bug is that issueStock drops the count in src/stock/stock.ts.', () => ({ path: 'src/stock/stock.ts' }));
		assert.equal(task.findings.length, 1);
		assert.equal(task.findings[0].path, 'src/stock/stock.ts');
		task.addFinding({ text: 'Need to check the handler', path: 'src/stock/stock.ts' });
		assert.equal(task.findings.length, 1);
		task.addFinding({ text: 'issueStock returns the remaining count', path: undefined });
		assert.equal(task.findings.length, 1);
	});

	it('says which earlier results are still valid', () => {
		const hash = fileHash('same');
		const validity = validityOf([{ path: 'a.ts', hash }, { path: 'b.ts', hash }], new Map([['a.ts', hash], ['b.ts', fileHash('changed')]]));
		assert.deepEqual(validity.valid, ['a.ts']);
		assert.deepEqual(validity.stale, ['b.ts']);
		assert.match(formatCarryOver({ answer: 'ok', written: ['a.ts'], valid: validity.valid, stale: validity.stale, leftover: [], resumeLeftover: false }), /Still valid/);
	});
});

describe('activity log', () => {
	it('redacts secrets, drops old logs, and drafts the steps by phase', async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'teenva-activity-'));
		roots.push(root);
		await appendActivity(root, 'chat-1', {
			at: '2026-12-31T10:00:00.000Z',
			agent: 'main',
			tool: 'read_file',
			target: 'src/a.ts',
			size: 12,
			outcome: 'ok',
			note: 'api_key=supersecret',
		});
		await appendActivity(root, 'chat-1', {
			at: '2026-12-31T10:00:05.000Z',
			agent: 'research',
			tool: 'grep_search',
			target: 'shipOrder',
			size: 40,
			outcome: 'ok',
			note: 'found it',
		});
		const lines = await readActivityLog(root, 'chat-1');
		assert.equal(lines.length, 2);
		assert.match(lines[0].note, /\[redacted\]/);
		assert.doesNotMatch(lines[0].note, /supersecret/);
		const draft = activityDraft(lines);
		assert.match(draft, /## Files read/);
		assert.match(draft, /## Searches/);
		assert.match(draft, /Time spent: 5s/);
		assert.equal(asksHowWorkWasDone('how was this work done?'), true);

		const old = path.join(workspaceSessionsDir(root), 'old.activity.jsonl');
		mkdirSync(path.dirname(old), { recursive: true });
		writeFileSync(old, '{}\n');
		const past = new Date(Date.now() - ACTIVITY_MAX_AGE_MS - 1000);
		utimesSync(old, past, past);
		const removed = await cleanupActivityLogs(root);
		assert.equal(removed.length, 1);
		assert.equal((await readActivityLog(root, 'chat-1')).length, 2);
	});

	it('reads carry-over from a saved snapshot', () => {
		const carried = carryFromSnapshot({ request: 'a', lastAnswer: 'The stock check is missing.', writtenPaths: ['src/a.ts'], leftoverTodos: ['Write tests'] });
		assert.equal(carried.answer, 'The stock check is missing.');
		assert.deepEqual(carried.leftover, ['Write tests']);
	});
});
