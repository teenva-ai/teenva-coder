import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FinishGuard } from '../src/finish-guard.ts';
import { openTodos, openTodosNudge, openTodosWarning } from '../src/todo-check.ts';

const todo = (content: string, status: string) => ({ content, status });

describe('open todos nudge', () => {
	it('says nothing for an empty list or a finished list', () => {
		assert.equal(openTodosNudge(undefined), undefined);
		assert.equal(openTodosNudge([]), undefined);
		assert.equal(openTodosNudge([todo('a', 'completed'), todo('b', 'done'), todo('c', 'cancelled')]), undefined);
	});

	it('lists open items from both the editor and the runtime vocabularies', () => {
		const text = openTodosNudge([todo('write tests', 'not-started'), todo('wire it', 'in-progress'), todo('docs', 'pending'), todo('done one', 'completed')]);
		assert.ok(text);
		assert.match(text, /3 todos are still open/);
		assert.match(text, /\[not-started\] write tests/);
		assert.match(text, /\[in-progress\] wire it/);
		assert.match(text, /\[not-started\] docs/);
		assert.doesNotMatch(text, /done one/);
		assert.match(text, /mark it done/);
		assert.match(text, /why it is dropped/);
	});

	it('shows at most 8 and counts the rest', () => {
		const many = Array.from({ length: 11 }, (_, index) => todo(`item ${index + 1}`, 'not-started'));
		const text = openTodosNudge(many) ?? '';
		assert.match(text, /11 todos are still open/);
		assert.match(text, /item 8/);
		assert.doesNotMatch(text, /item 9\b/);
		assert.match(text, /and 3 more/);
	});

	it('ignores items without text and accepts a title field', () => {
		assert.equal(openTodos([todo('  ', 'pending')]).length, 0);
		assert.equal(openTodos([{ title: 'from title', status: 'not-started' }]).length, 1);
	});

	it('writes a short note for a finish that went ahead', () => {
		const note = openTodosWarning([todo('a', 'pending'), todo('b', 'pending'), todo('c', 'pending'), todo('d', 'in-progress')]) ?? '';
		assert.match(note, /4 todo\(s\) were still open/);
		assert.match(note, /and 1 more/);
		assert.equal(openTodosWarning([todo('a', 'completed')]), undefined);
	});
});

describe('FinishGuard open todos', () => {
	const open = [todo('ship it', 'in-progress')];

	it('asks once, then lets the finish through with a note', async () => {
		const guard = new FinishGuard({ verify: false });
		const first = guard.openTodos({ todos: open });
		assert.match(first ?? '', /still open/);
		assert.equal(guard.openTodos({ todos: open }), undefined);
		assert.match(guard.openTodosNote({ todos: open }) ?? '', /todo check/);
		assert.equal(guard.asked.openTodos, true);
	});

	it('has no note when the model closed the list after the nudge', () => {
		const guard = new FinishGuard({ verify: false });
		guard.openTodos({ todos: open });
		assert.equal(guard.openTodosNote({ todos: [todo('ship it', 'completed')] }), undefined);
	});

	it('does nothing when the switch is off or the list is empty', () => {
		assert.equal(new FinishGuard({ verify: false, openTodos: false }).openTodos({ todos: open }), undefined);
		assert.equal(new FinishGuard({ verify: false }).openTodos({ todos: [] }), undefined);
		assert.equal(new FinishGuard({ verify: false, openTodos: false }).openTodosNote({ todos: open }), undefined);
	});

	it('is part of next(), after requirements and before review', async () => {
		const guard = new FinishGuard({ verify: false, requirements: false, review: false, quality: false });
		const tracker = { stopNudge: () => undefined } as never;
		const nudge = await guard.next(tracker, false, { changedFiles: 1, todos: open });
		assert.match(nudge ?? '', /still open/);
		assert.equal(await guard.next(tracker, false, { changedFiles: 1, todos: open }), undefined);
		const off = new FinishGuard({ verify: false, requirements: false, review: false, quality: false, openTodos: false });
		assert.equal(await off.next(tracker, false, { changedFiles: 1, todos: open }), undefined);
	});
});
