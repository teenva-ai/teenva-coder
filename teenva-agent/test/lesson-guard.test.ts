import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LessonGuard } from '../src/lesson-guard.ts';
import { parseSseEvents } from '../src/chat-completions.ts';

const reread = { id: 'a', rule: 'When you start a task, search and read the needed file once in a focused view. Ask again only for lines not yet shown. Do not reopen a shown range, and do not print the same file in the terminal.' };
const map = { id: 'b', rule: 'When search and the shown lines already cover the request, start editing. Do not repeat the same search with the same plan, and do not keep opening files after the needed lines are in view.' };
const stop = { id: 'c', rule: 'When the requested work is in the tree, the checks passed, and any required user path was used, write one short summary and stop. Do not restart that finished work after the summary.' };
const review = { id: 'h', rule: 'When a request says a field name stays as it is, keep that name as the only name for the value.' };

describe('lesson guard', () => {
	it('lets working memory answer a follow-up read of a file already opened', () => {
		const guard = new LessonGuard();
		guard.setLessons([reread, map]);
		assert.equal(guard.beforeTool({ name: 'read_files', input: { files: [{ path: 'a.ts' }] } }), undefined);
		guard.afterTool({ name: 'read_files', input: { files: [{ path: 'a.ts' }] } }, false);
		assert.equal(guard.beforeTool({ name: 'read_file', input: { filePath: 'a.ts', full: true } }), undefined);
		assert.equal(guard.beforeTool({ name: 'read_file', input: { filePath: 'a.ts', startLine: 20, endLine: 40 } }), undefined);
		assert.equal(guard.beforeTool({ name: 'run_in_terminal', input: { command: 'sed -n 1,40p a.ts' } }), undefined);
		assert.equal(guard.beforeTool({ name: 'edit', input: { path: 'a.ts' } }), undefined);
	});

	it('does not treat an old read-once lesson as a hard file lock', () => {
		const guard = new LessonGuard();
		guard.setLessons([{ id: 'a', rule: 'When you start a task, read each needed file once and then edit. Do not read the same file again, and do not open it a second time with a terminal command, unless a later edit changed it.' }]);
		guard.afterTool({ name: 'read_files', input: { files: [{ path: 'a.ts' }] } }, false);
		assert.equal(guard.beforeTool({ name: 'read_files', input: { files: [{ path: 'a.ts' }] } }), undefined);
		assert.equal(guard.stopReason, undefined);
	});

	it('stops the turn after a passing check and a summary', async () => {
		const guard = new LessonGuard();
		guard.setLessons([stop]);
		guard.afterTool({ name: 'edit', input: { path: 'a.ts' } }, false);
		guard.afterTool({ name: 'run_tests', input: {} }, false);
		guard.noteCheck(true);
		guard.noteAssistant('Done — the change is in place.');
		assert.equal(guard.beforeTool({ name: 'read_files', input: { path: 'a.ts' } }), undefined);
		const finished = await guard.finish(undefined, '', 'fix the total');
		assert.equal(finished.refusal, undefined);
		assert.equal(finished.stopTurn, true);
		const blocked = guard.beforeTool({ name: 'read_files', input: { path: 'a.ts' } });
		assert.match(blocked?.message ?? '', /summary was already written/);
		assert.equal(blocked?.stopTurn, true);
		assert.equal(blocked?.cleanStop, true);
	});

	it('keeps tools open when finish still refuses after a summary', async () => {
		const guard = new LessonGuard();
		guard.setLessons([stop]);
		guard.setRequest('When I click on a parcel in the warehouse list, open a details page.');
		guard.afterTool({ name: 'edit', input: { path: 'apps/web/app/warehouse/parcels/page.tsx' } }, false);
		guard.noteCheck(true);
		guard.noteAssistant('Fixed the parcel details page.');
		guard.setTree([{ path: 'apps/web/app/warehouse/parcels/page.tsx', text: '<h1>Parcels</h1>' }]);
		const missing = await guard.finish(undefined, '', 'When I click on a parcel in the warehouse list, open a details page.');
		assert.match(missing.refusal ?? '', /screen or call the route/);
		assert.equal(guard.beforeTool({ name: 'run_in_terminal', input: { command: 'curl http://127.0.0.1:3000/warehouse/parcels' } }), undefined);
	});

	it('keeps finish refusals in the turn after they repeat', async () => {
		const guard = new LessonGuard();
		guard.setRequest('When I click on a parcel in the warehouse list, open a details page.');
		guard.afterTool({ name: 'edit', input: { path: 'apps/web/app/warehouse/parcels/page.tsx' } }, false);
		guard.setTree([{ path: 'apps/web/app/warehouse/parcels/page.tsx', text: '<h1>Parcels</h1>' }]);
		for (let attempt = 0; attempt < 2; attempt++) {
			const missing = await guard.finish(undefined, '', 'When I click on a parcel in the warehouse list, open a details page.');
			assert.match(missing.refusal ?? '', /screen or call the route/);
			assert.equal(missing.stopTurn, false);
			assert.equal(guard.stopReason, undefined);
		}
		assert.equal(guard.beforeTool({ name: 'run_in_terminal', input: { command: 'curl http://127.0.0.1:3000/warehouse/parcels' } }), undefined);
		const released = await guard.finish(undefined, '', 'When I click on a parcel in the warehouse list, open a details page.');
		assert.equal(released.refusal, undefined);
	});

	it('does not block finish when the lesson review returns no verdict', async () => {
		const guard = new LessonGuard();
		guard.setLessons([review]);
		guard.afterTool({ name: 'edit', input: { path: 'a.ts' } }, false);
		const empty = await guard.finish(async () => '', 'a.ts', 'rename the account fields');
		assert.equal(empty.refusal, undefined);
		assert.equal(empty.verdicts[0]?.verdict, 'not seen');
	});

	it('refuses finish until the named page and its list entry were used', async () => {
		const guard = new LessonGuard();
		guard.setRequest('When I click on a parcel in the warehouse list, open a details page. Create the API.');
		guard.afterTool({ name: 'edit', input: { path: 'apps/web/app/warehouse/parcels/page.tsx' } }, false);
		guard.setTree([{ path: 'apps/web/app/warehouse/parcels/page.tsx', text: '<h1>Parcels</h1>' }]);
		const missing = await guard.finish(undefined, '', 'When I click on a parcel in the warehouse list, open a details page. Create the API.');
		assert.match(missing.refusal ?? '', /screen or call the route/);
		guard.afterTool({ name: 'run_in_terminal', input: { command: 'curl http://127.0.0.1:3000/warehouse/parcels/NP-1' } }, false);
		guard.setTree([{ path: 'apps/web/app/warehouse/parcels/page.tsx', text: '<Link href={`/warehouse/parcels/${id}`}>NP-1</Link>' }]);
		const opened = await guard.finish(undefined, '', 'When I click on a parcel in the warehouse list, open a details page. Create the API.');
		assert.equal(opened.refusal, undefined);
	});

	it('does not treat ordinary coding talk as a screen the user must open', async () => {
		const guard = new LessonGuard();
		guard.afterTool({ name: 'edit', input: { path: 'src/stock.ts' } }, false);
		const listed = await guard.finish(undefined, '', 'update reserveStock and list the callers of reserveStock');
		assert.equal(listed.refusal, undefined);
		const api = await new LessonGuard().finish(undefined, '', 'fix the API client in src/client.ts');
		assert.equal(api.refusal, undefined);
		const page = await new LessonGuard().finish(undefined, '', 'rename the details field on the order page');
		assert.equal(page.refusal, undefined);
	});

	it('refuses finish while the review marks a lesson ignored', async () => {
		const guard = new LessonGuard();
		guard.setLessons([review]);
		guard.afterTool({ name: 'edit', input: { path: 'a.ts' } }, false);
		const result = await guard.finish(async () => '[{"id":"h","verdict":"ignored","detail":"a second name was added"}]', 'a.ts', 'rename the account fields');
		assert.match(result.refusal ?? '', /Lesson ignored/);
		const again = await guard.finish(async () => '[{"id":"h","verdict":"ignored","detail":"a second name was added"}]', 'a.ts', 'rename the account fields');
		assert.match(again.refusal ?? '', /Lesson ignored/);
		const released = await guard.finish(async () => '[{"id":"h","verdict":"ignored","detail":"a second name was added"}]', 'a.ts', 'rename the account fields');
		assert.equal(released.refusal, undefined);
	});

	it('does nothing when no lesson was injected', async () => {
		const guard = new LessonGuard();
		guard.afterTool({ name: 'read_files', input: { path: 'a.ts' } }, false);
		assert.equal(guard.beforeTool({ name: 'read_files', input: { path: 'a.ts' } }), undefined);
		const result = await guard.finish(undefined, '', 'fix it');
		assert.equal(result.refusal, undefined);
		assert.deepEqual(result.verdicts, []);
	});

	it('reads the lesson list from a completion stream', () => {
		const parsed = parseSseEvents([
			`data: ${JSON.stringify({ teenva_lessons: [reread], choices: [{ delta: { content: 'Hi' } }] })}`,
			'data: {"choices":[{"finish_reason":"stop","delta":{}}]}',
			'data: [DONE]',
		].join('\n\n'));
		assert.equal(parsed.lessons?.[0]?.id, 'a');
	});
});
