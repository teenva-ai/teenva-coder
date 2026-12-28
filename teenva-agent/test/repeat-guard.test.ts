import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { repeatedStep, replyLoopNudge, ReplyWatch, stepLoopNudge, type ReplyPart, type TurnStep } from '../src/repeat-guard.ts';
import { NO_PROGRESS_NOTE } from '../src/work-habits.ts';

/** Sends the text in small pieces, as a stream does. Returns the loop and how much was read before it was noticed. */
function stream(part: ReplyPart, text: string, size = 7) {
	const watch = new ReplyWatch(part);
	for (let at = 0; at < text.length; at += size) {
		const loop = watch.push(text.slice(at, at + size));
		if (loop) {
			return { ...loop, read: at + size };
		}
	}
	return undefined;
}

const PARAGRAPH = 'Wait, the test still fails because the pattern keeps its slash. Let me look at the function again and see where the slash is removed.\n';

describe('a loop inside one reply', () => {
	it('is noticed at the third repeat of a passage', () => {
		const loop = stream('thinking', `The user wants a fix.\n${PARAGRAPH.repeat(20)}`);
		assert.ok(loop);
		assert.ok(loop.read < PARAGRAPH.length * 4 + 100, String(loop.read));
		assert.match(loop.piece, /keeps its slash/);
	});

	it('keeps the text before the repeats', () => {
		const loop = stream('text', `I found the cause.\n\n${PARAGRAPH.repeat(20)}`);
		assert.ok(loop?.keep.startsWith('I found the cause.'));
		assert.ok(loop.keep.length < PARAGRAPH.length * 2 + 40);
	});

	it('is noticed when other words stand in between', () => {
		const turns = Array.from({ length: 20 }, (_, i) => `Attempt ${i}, thinking about part ${i * 7}.\n${PARAGRAPH}Hmm, number ${i} then.\n`);
		assert.ok(stream('thinking', turns.join('')));
	});

	it('is noticed for a short sentence only after many repeats', () => {
		assert.equal(stream('thinking', 'Let me check the file. '.repeat(3)), undefined);
		assert.ok(stream('thinking', 'Let me check the file. '.repeat(20)));
	});

	it('is not seen in lists, tables, borders and code', () => {
		const table = Array.from({ length: 40 }, (_, i) => `| ${i + 1} | Not run yet | | | | | |`).join('\n');
		assert.equal(stream('text', table), undefined);
		assert.equal(stream('text', '| | | | |\n'.repeat(60)), undefined);
		assert.equal(stream('text', '-'.repeat(900)), undefined);
		assert.equal(stream('text', `Here it is:\n\`\`\`html\n${'<li class="item">Item</li>\n'.repeat(12)}\`\`\`\n`), undefined);
		assert.equal(stream('tool input', '<path d="M0 0h24v24H0z" fill="none"/>\\n'.repeat(30)), undefined);
	});

	it('is noticed in a file that is written without end', () => {
		assert.ok(stream('tool input', 'export const value = compute(input);\\n'.repeat(400)));
	});

	it('is not seen in real files', () => {
		for (const file of ['../README.md', '../src/runtime.ts', '../src/verification.ts', '../test/plan-guard-options.test.ts']) {
			const text = readFileSync(new URL(file, import.meta.url), 'utf8');
			assert.equal(stream('tool input', text, 400), undefined, file);
			assert.equal(stream('text', `\`\`\`\n${text.replaceAll('```', '')}`, 400), undefined, file);
		}
		assert.equal(stream('text', readFileSync(new URL('../README.md', import.meta.url), 'utf8'), 50), undefined);
	});

	it('stays fast on a long reply', () => {
		const long = Array.from({ length: 4_000 }, (_, i) => `Line ${i} says something about topic ${(i * 7919) % 1000}.`).join('\n');
		const started = Date.now();
		assert.equal(stream('text', long, 20), undefined);
		assert.ok(Date.now() - started < 3_000, `${Date.now() - started} ms`);
	});
});

const step = (name: string, input: unknown, result: string, text = ''): TurnStep => ({ text, thinking: '', calls: [{ name, input, result }] });
const read = step('read_file', { path: 'a.ts' }, 'one');

describe('the same step again and again', () => {
	it('is reported the third time, not the second', () => {
		assert.equal(repeatedStep([read, read]), undefined);
		assert.equal(repeatedStep([read, read, read])?.times, 3);
	});

	it('is not hidden by our own note under a result', () => {
		assert.equal(repeatedStep([read, read, step('read_file', { path: 'a.ts' }, `one\n${NO_PROGRESS_NOTE}`)])?.times, 3);
	});

	it('is found when two steps take turns', () => {
		const list = step('list_dir', { path: '.' }, 'a.ts');
		assert.equal(repeatedStep([read, list, read, list, read])?.times, 3);
	});

	it('is over as soon as the model does something else', () => {
		assert.equal(repeatedStep([read, read, read, step('read_file', { path: 'b.ts' }, 'two')]), undefined);
	});

	it('does not mean a check that is run again after a change', () => {
		const check = (result: string) => step('run_in_terminal', { command: 'npm test' }, result);
		assert.equal(repeatedStep([check('3 failed'), check('1 failed'), check('0 failed')]), undefined);
	});

	it('does not mean waiting for a command', () => {
		const wait = step('get_terminal_output', { id: '1' }, 'still running');
		assert.equal(repeatedStep([wait, wait, wait, wait]), undefined);
		const bash = step('read_bash', { shellId: '1' }, 'still running');
		assert.equal(repeatedStep([bash, bash, bash, bash]), undefined);
	});

	it('counts an edit whatever it returned, and says to read the file', () => {
		const edit = (result: string) => step('replace_string_in_file', { filePath: 'a.ts', oldString: 'x', newString: 'y' }, result);
		const repeat = repeatedStep([edit('not found'), read, edit('ok'), read, edit('matched 2 places')]);
		assert.equal(repeat?.edit, true);
		assert.match(stepLoopNudge(repeat!), /3 times.*Read the current content of the file first/s);
	});

	it('counts nearly the same text, but not short lines', () => {
		const say = (text: string, path: string) => step('read_file', { path }, path, text);
		const plan = 'Planning the resume flow, first checking how transcripts are saved today so the plan builds on real code';
		assert.equal(repeatedStep([say(plan, 'a'), say(`${plan}.`, 'b'), say(plan, 'c')])?.times, 3);
		assert.equal(repeatedStep([say('Now the next file.', 'a'), say('Now the next file.', 'b'), say('Now the next file.', 'c')]), undefined);
	});
});

it('the note names what was repeated', () => {
	assert.match(replyLoopNudge('thinking', PARAGRAPH), /thinking repeated.*keeps its slash.*different next step/s);
});
