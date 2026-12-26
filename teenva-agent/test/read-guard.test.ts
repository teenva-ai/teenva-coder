import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MemoryHost } from '../src/memory-host.ts';
import { runAgent } from '../src/runtime.ts';
import { scriptModel } from '../src/harness/script-model.ts';
import { FileReadLedger, VerificationTracker, contentState, readFileStates, sessionReadLedger } from '../src/verification.ts';
import type { Message, ModelResponse } from '../src/types.ts';

const FILE = '/repo/a.ts';
const BLOCKED = /has not been read since it last changed/;
const states = (text: string | undefined) => new Map([[FILE, text === undefined ? undefined : contentState(text)]]);
const edit = (tracker: VerificationTracker, text: string | undefined) =>
	tracker.beforeTool('replace_string_in_file', { filePath: FILE, oldString: 'x', newString: 'y' }, states(text));
const read = (tracker: VerificationTracker, callId: string, text: string | undefined) =>
	tracker.afterTool('read_file', { filePath: FILE }, 'text', false, { callId, states: states(text) });
const edited = (tracker: VerificationTracker, callId: string, text: string | undefined) =>
	tracker.afterTool('replace_string_in_file', { filePath: FILE, oldString: 'x', newString: 'y' }, 'ok', false, { callId, states: states(text) });

/** A turn of a session whose request held these tool results. */
function turn(reads: FileReadLedger, ...visible: string[]): VerificationTracker {
	const tracker = new VerificationTracker({ reads, root: '/repo' });
	tracker.noteHistory(visible);
	return tracker;
}

describe('read guard across turns', () => {
	it('accepts a file read in an earlier turn that has not changed', () => {
		const reads = new FileReadLedger();
		read(turn(reads), 'r1', 'v1');
		assert.equal(edit(turn(reads, 'r1'), 'v1'), undefined);
	});

	it('blocks once per version when the file changed outside', () => {
		const reads = new FileReadLedger();
		read(turn(reads), 'r1', 'v1');
		const next = turn(reads, 'r1');
		assert.match(edit(next, 'v2') ?? '', BLOCKED);
		assert.equal(edit(next, 'v2'), undefined);
		assert.match(edit(next, 'v3') ?? '', BLOCKED);
		read(next, 'r2', 'v3');
		assert.equal(edit(next, 'v3'), undefined);
	});

	it('blocks after a compaction dropped the read, and keeps a read that stayed', () => {
		const reads = new FileReadLedger();
		const tracker = turn(reads);
		read(tracker, 'r1', 'v1');
		tracker.noteHistory(['r1'], ['r0', 'r1']);
		assert.equal(edit(tracker, 'v1'), undefined);
		tracker.noteHistory([], ['r1']);
		assert.match(edit(tracker, 'v1') ?? '', BLOCKED);
	});

	it('does not block for ever when every request is compacted down to nothing', () => {
		const tracker = turn(new FileReadLedger());
		let blocks = 0;
		for (let round = 0; round < 6; round++) {
			blocks += edit(tracker, 'v1') ? 1 : 0;
			read(tracker, `r${round}`, 'v1');
			tracker.noteHistory([], [`r${round}`]);
		}
		assert.equal(blocks, 2);
	});

	it('blocks when the history no longer holds the read, or was never reported', () => {
		const reads = new FileReadLedger();
		read(turn(reads), 'r1', 'v1');
		assert.match(edit(turn(reads), 'v1') ?? '', BLOCKED);
		assert.match(edit(new VerificationTracker({ reads, root: '/repo' }), 'v1') ?? '', BLOCKED);
	});

	it('blocks in another session', () => {
		read(turn(sessionReadLedger('read-guard-a')), 'r1', 'v1');
		assert.match(edit(turn(sessionReadLedger('read-guard-b'), 'r1'), 'v1') ?? '', BLOCKED);
		assert.equal(edit(turn(sessionReadLedger('read-guard-a'), 'r1'), 'v1'), undefined);
	});

	it('accepts a second edit after the own edit, in the same and in a later turn', () => {
		const reads = new FileReadLedger();
		const tracker = turn(reads);
		read(tracker, 'r1', 'v1');
		edited(tracker, 'e1', 'v2');
		assert.equal(edit(tracker, 'v2'), undefined);
		assert.equal(edit(turn(reads, 'r1', 'e1'), 'v2'), undefined);
		assert.match(edit(turn(reads, 'e1'), 'v2') ?? '', BLOCKED, 'the edit alone does not hold the file content');
	});

	it('trusts an unknown state only within the turn, and a failed lookup never throws', async () => {
		const reads = new FileReadLedger();
		const tracker = turn(reads);
		read(tracker, 'r1', undefined);
		assert.equal(edit(tracker, undefined), undefined);
		assert.match(edit(turn(reads, 'r1'), undefined) ?? '', BLOCKED);
		assert.deepEqual([...await readFileStates(['gone'], async () => { throw new Error('ENOENT'); })], [['gone', undefined]]);
	});

	it('matches relative and absolute spellings of a path', () => {
		const tracker = turn(new FileReadLedger());
		tracker.afterTool('read_file', { filePath: 'a.ts' }, 'text', false, { callId: 'r1', states: new Map([['a.ts', contentState('v1')]]) });
		assert.equal(edit(tracker, 'v1'), undefined);
	});

	it('keeps the record bounded per session and in the number of sessions', () => {
		const reads = new FileReadLedger();
		for (let i = 0; i < FileReadLedger.MAX_RECORDS + 20; i++) {
			reads.add({ file: `/repo/f${i}.ts`, callId: `c${i}`, state: 's', turn: Symbol() });
		}
		assert.equal(reads.size, FileReadLedger.MAX_RECORDS);
		assert.equal(reads.of('/repo/f0.ts').length, 0);
		const first = sessionReadLedger('read-guard-bound');
		for (let i = 0; i < 40; i++) {
			sessionReadLedger(`read-guard-fill-${i}`);
		}
		assert.notEqual(sessionReadLedger('read-guard-bound'), first);
	});
});

describe('read guard in the standalone run', () => {
	const call = (id: string, name: string, input: unknown): ModelResponse => ({ toolCalls: [{ id, name, input }] });
	const run = (host: MemoryHost, sessionId: string | undefined, responses: ModelResponse[], initialMessages?: Message[]) => runAgent({
		host,
		sessionId,
		initialMessages,
		model: scriptModel(responses),
		profile: { id: 'teenva-ai', label: 'Teenva AI', toolUse: true, vision: false, maxInputTokens: 1_000_000, maxOutputTokens: 4096 },
		userMessage: 'Fix it',
		harnessTools: true,
		maxTurns: 6,
		guards: { verify: false, requirements: false, review: false },
	});
	const replace = (id: string, from: string, to: string) => call(id, 'edit', { path: 'a.ts', old: from, new: to });
	const result = (messages: Message[], id: string) => messages.find(message => message.role === 'tool' && message.toolCallId === id)?.content ?? '';

	it('keeps the reads of a resumed session until the file changes outside', async () => {
		const host = new MemoryHost('/repo');
		host.files.set(FILE, 'one\n');
		const first = await run(host, 'standalone-1', [call('r', 'read_files', { files: [{ path: 'a.ts' }] }), { text: 'Read.' }]);
		const second = await run(host, 'standalone-1', [replace('e1', 'one', 'two'), replace('e2', 'two', 'three'), { text: 'Done.' }], first.messages);
		assert.equal(host.files.get(FILE), 'three\n');
		host.files.set(FILE, 'four\n');
		const third = await run(host, 'standalone-1', [replace('e3', 'four', 'five'), { text: 'Done.' }], second.messages);
		assert.match(result(third.messages, 'e3'), BLOCKED);
	});

	it('does not share reads without a session id', async () => {
		const host = new MemoryHost('/repo');
		host.files.set(FILE, 'one\n');
		const first = await run(host, undefined, [call('r', 'read_files', { files: [{ path: 'a.ts' }] }), { text: 'Read.' }]);
		const second = await run(host, undefined, [replace('e1', 'one', 'two'), { text: 'Done.' }], first.messages);
		assert.match(result(second.messages, 'e1'), BLOCKED);
	});
});
