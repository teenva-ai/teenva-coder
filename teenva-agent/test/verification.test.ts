import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { designSpecPath } from '../src/workspace-state.ts';
import { MemoryHost } from '../src/memory-host.ts';
import type { BrowserRequest, BrowserResult, TeenvaHost } from '../src/types.ts';
import {
	CHECK_TOOL_NAMES,
	DEFAULT_DESIGN_SPEC_PATH,
	VerificationTracker,
	canonicalToolName,
	designSpecFinishNote,
	isCheckCommand,
	isUiPath,
	requirePassingBuildCheck,
	runDesignSpecCheck,
	verifyMaxNudges,
} from '../src/verification.ts';

const SRC = '/w/src/a.ts';
const edit = (file = SRC) => ({ name: 'replace_string_in_file', input: { filePath: file, oldString: 'a', newString: 'b' } });

function applyEdit(tracker: VerificationTracker, file = SRC): void {
	tracker.afterTool('read_file', { filePath: file }, 'code', false);
	const call = edit(file);
	assert.equal(tracker.beforeTool(call.name, call.input), undefined);
	tracker.afterTool(call.name, call.input, 'ok', false);
}

describe('verification: check command detection', () => {
	it('recognises test, build, lint and type-check commands', () => {
		for (const command of ['npm test', 'npm run build', 'pnpm run lint', 'yarn test', 'pytest -q', 'npx vitest --run', 'tsc --noEmit',
			'cargo test', 'go test ./...', 'node --experimental-strip-types --test test/a.test.ts', 'python -m unittest', 'cd app && npm run test',
			'./gradlew build', 'dotnet test', 'make check']) {
			assert.equal(isCheckCommand(command), true, command);
		}
	});

	it('does not treat ordinary commands as checks', () => {
		for (const command of ['ls -la', 'git status', 'cat package.json', 'echo done', 'mkdir src']) {
			assert.equal(isCheckCommand(command), false, command);
		}
	});

	it('maps contributed tool names and lists the check tools', () => {
		assert.equal(canonicalToolName('copilot_getErrors'), 'get_errors');
		assert.equal(canonicalToolName('run_in_terminal'), 'run_in_terminal');
		assert.ok(CHECK_TOOL_NAMES.has('get_errors') && CHECK_TOOL_NAMES.has('run_in_terminal') && CHECK_TOOL_NAMES.has('runTests'));
	});
});

describe('verification: nudge before the model stops', () => {
	it('nudges once an edit has no check after it, naming the file', () => {
		const tracker = new VerificationTracker();
		applyEdit(tracker);
		const nudge = tracker.stopNudge(true);
		assert.match(nudge ?? '', /a\.ts/);
		assert.match(nudge ?? '', /not checked/);
	});

	it('does not nudge when nothing was edited, or only docs were', () => {
		assert.equal(new VerificationTracker().stopNudge(true), undefined);
		const tracker = new VerificationTracker();
		applyEdit(tracker, '/w/README.md');
		assert.equal(tracker.stopNudge(true), undefined);
	});

	it('does not nudge when no tool could check the change', () => {
		const tracker = new VerificationTracker();
		applyEdit(tracker);
		assert.equal(tracker.stopNudge(false), undefined);
	});

	it('is satisfied by a passing get_errors', () => {
		const tracker = new VerificationTracker();
		applyEdit(tracker);
		tracker.afterTool('get_errors', { filePaths: [SRC] }, 'No errors found.', false);
		assert.equal(tracker.stopNudge(true), undefined);
	});

	it('is not satisfied by get_errors that lists errors', () => {
		const tracker = new VerificationTracker();
		applyEdit(tracker);
		tracker.afterTool('get_errors', { filePaths: [SRC] }, "a.ts line 3: Cannot find name 'x'", false);
		assert.match(tracker.stopNudge(true) ?? '', /last check failed/);
	});

	it('is satisfied by a passing test command and not by an unrelated command', () => {
		const passing = new VerificationTracker();
		applyEdit(passing);
		passing.afterTool('run_in_terminal', { command: 'npm test' }, 'ok\nExit code: 0', false);
		assert.equal(passing.stopNudge(true), undefined);

		const unrelated = new VerificationTracker();
		applyEdit(unrelated);
		unrelated.afterTool('run_in_terminal', { command: 'ls' }, 'a.ts\nExit code: 0', false);
		assert.match(unrelated.stopNudge(true) ?? '', /not checked/);
	});

	it('treats a failing exit code, a failed-test line, and a tool error as a failed check', () => {
		for (const [text, failed] of [['2 failed, 5 passed\nExit code: 1', false], ['all good', true], ['error TS2304: Cannot find name', false]] as const) {
			const tracker = new VerificationTracker();
			applyEdit(tracker);
			tracker.afterTool('run_in_terminal', { command: 'npm test' }, text, failed);
			assert.match(tracker.stopNudge(true) ?? '', /last check failed/, text);
		}
	});

	it('asks again when the model edits after a passing check', () => {
		const tracker = new VerificationTracker();
		applyEdit(tracker);
		tracker.afterTool('get_errors', {}, 'No errors found.', false);
		applyEdit(tracker, '/w/src/b.ts');
		assert.match(tracker.stopNudge(true) ?? '', /b\.ts/);
	});

	it('stops nudging after the limit so a stubborn model cannot loop', () => {
		const tracker = new VerificationTracker();
		applyEdit(tracker);
		assert.ok(tracker.stopNudge(true));
		assert.ok(tracker.stopNudge(true));
		assert.equal(tracker.stopNudge(true), undefined);
		assert.equal(tracker.nudgeCount, VerificationTracker.MAX_NUDGES);
	});

	it('honours TEENVA_VERIFY_MAX_NUDGES and TEENVA_REQUIRE_PASSING_CHECK', () => {
		const saved = [process.env.TEENVA_VERIFY_MAX_NUDGES, process.env.TEENVA_REQUIRE_PASSING_CHECK];
		process.env.TEENVA_VERIFY_MAX_NUDGES = '2';
		process.env.TEENVA_REQUIRE_PASSING_CHECK = '1';
		try {
			assert.equal(verifyMaxNudges(), 2);
			assert.equal(requirePassingBuildCheck(), true);
			const tracker = new VerificationTracker();
			applyEdit(tracker);
			assert.ok(tracker.stopNudge(true));
			assert.ok(tracker.stopNudge(true));
			assert.match(tracker.stopNudge(true) ?? '', /cannot finish yet|not passed since/i);
			tracker.afterTool('run_in_terminal', { command: 'npm run build' }, 'ok\nExit code: 0', false);
			assert.equal(tracker.stopNudge(true), undefined);
		} finally {
			if (saved[0] === undefined) {
				delete process.env.TEENVA_VERIFY_MAX_NUDGES;
			} else {
				process.env.TEENVA_VERIFY_MAX_NUDGES = saved[0];
			}
			if (saved[1] === undefined) {
				delete process.env.TEENVA_REQUIRE_PASSING_CHECK;
			} else {
				process.env.TEENVA_REQUIRE_PASSING_CHECK = saved[1];
			}
		}
	});

	it('ignores a failed edit', () => {
		const tracker = new VerificationTracker();
		tracker.afterTool('replace_string_in_file', edit().input, 'String replacement failed', true);
		assert.equal(tracker.stopNudge(true), undefined);
	});

	it('names at most five files', () => {
		const tracker = new VerificationTracker();
		for (let i = 0; i < 7; i++) {
			applyEdit(tracker, `/w/src/f${i}.ts`);
		}
		assert.match(tracker.stopNudge(true) ?? '', /and 2 more/);
	});
});

describe('verification: retry discipline', () => {
	function fail(tracker: VerificationTracker): void {
		tracker.afterTool('run_in_terminal', { command: 'npm test' }, '1 failed\nExit code: 1', false);
	}

	it('lets one failure be followed by another edit', () => {
		const tracker = new VerificationTracker();
		applyEdit(tracker);
		fail(tracker);
		assert.equal(tracker.beforeTool('replace_string_in_file', edit().input), undefined);
	});

	it('blocks the next edit after two failed checks until the model looks, once', () => {
		const tracker = new VerificationTracker();
		applyEdit(tracker);
		fail(tracker);
		applyEdit(tracker);
		fail(tracker);
		assert.match(tracker.beforeTool('replace_string_in_file', edit().input) ?? '', /last 2 checks failed/);
		assert.equal(tracker.beforeTool('replace_string_in_file', edit().input), undefined, 'the gate fires once');
	});

	it('does not block when the model re-read the file after the failure', () => {
		const tracker = new VerificationTracker();
		applyEdit(tracker);
		fail(tracker);
		applyEdit(tracker);
		fail(tracker);
		tracker.afterTool('read_file', { filePath: SRC }, 'code', false);
		assert.equal(tracker.beforeTool('replace_string_in_file', edit().input), undefined);
	});

	it('also counts a search as looking again', () => {
		const tracker = new VerificationTracker();
		applyEdit(tracker);
		fail(tracker);
		applyEdit(tracker);
		fail(tracker);
		tracker.afterTool('grep_search', { query: 'x' }, 'hits', false);
		assert.equal(tracker.beforeTool('replace_string_in_file', edit().input), undefined);
	});

	it('arms again on the next failure and resets on a pass', () => {
		const tracker = new VerificationTracker();
		for (let i = 0; i < 2; i++) {
			applyEdit(tracker);
			fail(tracker);
		}
		assert.ok(tracker.beforeTool('replace_string_in_file', edit().input));
		tracker.afterTool('replace_string_in_file', edit().input, 'ok', false);
		fail(tracker);
		assert.ok(tracker.beforeTool('replace_string_in_file', edit().input), 'a third failure arms the gate again');
		tracker.afterTool('read_file', { filePath: SRC }, 'x', false);
		applyEdit(tracker);
		tracker.afterTool('run_in_terminal', { command: 'npm test' }, 'ok\nExit code: 0', false);
		fail(tracker);
		assert.equal(tracker.beforeTool('replace_string_in_file', edit().input), undefined, 'a pass reset the count');
	});
});

describe('verification: read before a fuzzy edit', () => {
	it('blocks insert_edit_into_file on a file that was not read, once', () => {
		const tracker = new VerificationTracker();
		const input = { filePath: SRC, code: 'x', explanation: 'e' };
		assert.match(tracker.beforeTool('insert_edit_into_file', input) ?? '', /has not been read/);
		assert.equal(tracker.beforeTool('insert_edit_into_file', input), undefined);
	});

	it('allows it after the file was read, including through the contributed name', () => {
		const tracker = new VerificationTracker();
		tracker.afterTool('copilot_readFile', { filePath: SRC }, 'code', false);
		assert.equal(tracker.beforeTool('copilot_insertEdit', { filePath: SRC, code: 'x' }), undefined);
	});

	it('gates an exact replace on an unread file once, but never a new file', () => {
		const tracker = new VerificationTracker();
		assert.match(tracker.beforeTool('replace_string_in_file', edit().input) ?? '', /Blocked once: .*has not been read/);
		assert.equal(tracker.beforeTool('replace_string_in_file', edit().input), undefined, 'the second try is allowed');
		assert.equal(tracker.beforeTool('create_file', { filePath: '/w/new.ts', content: '' }), undefined);
	});

	it('can be switched off', () => {
		const tracker = new VerificationTracker({ readBeforeEdit: false });
		assert.equal(tracker.beforeTool('replace_string_in_file', edit().input), undefined);
	});

	it('gates apply_patch Update but not Add, and accepts a file the model wrote itself', () => {
		const tracker = new VerificationTracker();
		const update = { input: '*** Begin Patch\n*** Update File: /w/src/u.ts\n@@\n-a\n+b\n*** End Patch' };
		assert.match(tracker.beforeTool('apply_patch', update) ?? '', /u\.ts/);
		const add = { input: '*** Begin Patch\n*** Add File: /w/src/n.ts\n+x\n*** End Patch' };
		assert.equal(tracker.beforeTool('apply_patch', add), undefined);
		tracker.afterTool('apply_patch', add, 'ok', false);
		const later = { input: '*** Begin Patch\n*** Update File: /w/src/n.ts\n@@\n-x\n+y\n*** End Patch' };
		assert.equal(tracker.beforeTool('apply_patch', later), undefined);
	});

	it('accepts JSON string input like the editor passes', () => {
		const tracker = new VerificationTracker();
		assert.match(tracker.beforeTool('insert_edit_into_file', JSON.stringify({ filePath: SRC, code: 'x' })) ?? '', /has not been read/);
	});
});

describe('verification: light touch on trivial edits', () => {
	it('lets an edit through when a search result already showed the exact text', () => {
		const tracker = new VerificationTracker({ readBeforeEdit: true });
		tracker.afterTool('search', { query: 'recieve' }, "/repo/src/msg.ts:1: export const msg = 'recieve me';", false);
		assert.equal(tracker.beforeTool('edit', { path: 'src/msg.ts', old: 'recieve', new: 'receive' }), undefined);
	});

	it('a list of replacements passes only when a search showed every replaced text', () => {
		const tracker = new VerificationTracker({ readBeforeEdit: true });
		tracker.afterTool('search', { query: 'pill' }, '/repo/src/a.cjs:2: \tconst { badge } = load();\n/repo/src/a.cjs:3: \treturn badge(text);', false);
		const seen = [{ old: 'const { badge } = load();', new: 'const { pill } = load();' }, { old: 'return badge(text);', new: 'return pill(text);' }];
		const edit = (replacements: unknown[]) => new RegExp('not been read').test(tracker.beforeTool('edit', { path: 'src/a.cjs', replacements }) ?? '');
		assert.equal(edit(seen), false);
		assert.equal(tracker.beforeTool('replace_string_in_file', { filePath: 'src/b.cjs', oldString: 'return badge(text);', newString: 'return pill(text);' }), undefined);
		assert.equal(edit([...seen, { old: 'export const guess = 1;', new: 'export const guess = 2;' }]), true);
		assert.match(new VerificationTracker({ readBeforeEdit: true }).beforeTool('edit', { path: 'src/a.cjs', replacements: [{ new: 'x' }] }) ?? '', /not been read/);
	});

	it('still blocks an edit when the text was never seen', () => {
		const tracker = new VerificationTracker({ readBeforeEdit: true });
		assert.match(tracker.beforeTool('edit', { path: 'src/msg.ts', old: 'recieve', new: 'receive' }) ?? '', /not been read/);
	});

	it('does not ask for a check after a marker or data file', () => {
		const tracker = new VerificationTracker();
		tracker.afterTool('edit', { path: 'demo-output/.gitkeep', old: '', new: '' }, 'Created', false);
		assert.equal(tracker.stopNudge(true), undefined);
	});

	it('tells the model what to do when no check exists', () => {
		const tracker = new VerificationTracker();
		tracker.afterTool('edit', { path: 'src/a.ts', old: 'a', new: 'b' }, 'ok', false);
		assert.match(tracker.stopNudge(true) ?? '', /do not keep searching/);
	});
});

describe('verification: run_tests that found nothing to run', () => {
	it('is not a failed check, so it cannot block finishing; the edit stays unchecked', () => {
		const tracker = new VerificationTracker();
		applyEdit(tracker);
		tracker.afterTool('run_tests', { files: ['src/a.ts'] }, 'No tests were run: no related test files were found for src/a.ts. Pass test files, or a pattern for a name filter.', true);
		assert.equal(tracker.status.lastCheckFailed, false);
		assert.equal(tracker.status.checkRan, false);
		assert.equal(tracker.status.uncheckedEdits, true);
	});

	it('a real test failure still counts as a failed check', () => {
		const tracker = new VerificationTracker();
		applyEdit(tracker);
		tracker.afterTool('run_tests', {}, 'run_tests: vitest\nResult: FAILED, 1 failed, 1 passed (exit 1)', true);
		assert.equal(tracker.status.lastCheckFailed, true);
	});
});

const TINY_PNG = Uint8Array.from(Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64',
));

function hostWithDesignSpec(browserFn?: (request: BrowserRequest) => Promise<BrowserResult>): TeenvaHost {
	const host = new MemoryHost('/repo');
	host.bytes.set(designSpecPath('/repo'), TINY_PNG);
	host.files.set('/repo/src/ui.html', '<!DOCTYPE html><html><body><h1>Hi</h1></body></html>\n');
	if (browserFn) {
		host.browser = browserFn;
	}
	return host;
}

describe('verification: design-spec check (5.9.F2)', () => {
	it('recognises UI paths and ignores non-UI edits for the design-spec gate', () => {
		assert.equal(isUiPath('src/Button.tsx'), true);
		assert.equal(isUiPath('src/a.ts'), false);
		const tracker = new VerificationTracker();
		applyEdit(tracker, '/w/src/a.ts');
		assert.equal(tracker.needsDesignSpecCheck(), false);
		tracker.afterTool('edit', { path: 'src/Button.tsx', old: '', new: 'export const B = () => null;\n' }, 'ok', false);
		assert.equal(tracker.needsDesignSpecCheck(), true);
		assert.ok(tracker.uiFiles.some(file => file.includes('Button.tsx')));
	});

	it('skips when no UI files were written (non-UI tasks stay quiet)', async () => {
		const result = await runDesignSpecCheck({
			host: hostWithDesignSpec(),
			uiFiles: [],
		});
		assert.equal(result.status, 'skipped');
		assert.match(result.note, /no UI files/);
	});

	it('skips when the design image is missing', async () => {
		const host = new MemoryHost('/repo');
		const result = await runDesignSpecCheck({
			host,
			uiFiles: ['src/Button.tsx'],
		});
		assert.equal(result.status, 'skipped');
		assert.match(result.note, /no design image/);
	});

	it('attaches images when browser works but remote compare is absent', async () => {
		const host = hostWithDesignSpec(async (request) => {
			if (request.action === 'open' || request.action === 'navigate') {
				return { output: `Opened ${request.url}` };
			}
			return {
				output: 'screenshot attached',
				image: { mediaType: 'image/png', base64: Buffer.from(TINY_PNG).toString('base64') },
			};
		});
		const result = await runDesignSpecCheck({
			host,
			uiFiles: ['src/ui.html'],
			pagePath: 'src/ui.html',
			requirementBullets: ['primary button is blue'],
		});
		assert.equal(result.status, 'attached');
		assert.equal(result.images?.length, 2);
		assert.match(result.note, /not configured|attached/i);
	});

	it('calls remote compare-image when a remote client exists', async () => {
		const host = hostWithDesignSpec(async (request) => {
			if (request.action === 'open' || request.action === 'navigate') {
				return { output: `Opened ${request.url}` };
			}
			return {
				output: 'screenshot attached',
				image: { mediaType: 'image/png', base64: Buffer.from(TINY_PNG).toString('base64') },
			};
		});
		let called = '';
		const result = await runDesignSpecCheck({
			host,
			uiFiles: ['src/ui.html'],
			pagePath: 'src/ui.html',
			requirementBullets: ['title is centered'],
			remote: {
				baseUrl: 'https://example.test',
				fetchImpl: (async (_url, init) => {
					called = String(_url);
					assert.match(String(init?.body), /design_image/);
					return new Response(JSON.stringify({ text: '- spacing is tight\n- color mismatch on CTA' }), {
						status: 200,
						headers: { 'content-type': 'application/json' },
					});
				}) as typeof fetch,
			},
		});
		assert.match(called, /\/agent-tools\/compare-image$/);
		assert.equal(result.status, 'compared');
		assert.ok(result.findings && result.findings.length >= 1);
	});

	it('designSpecFinishNote is a no-op without UI writes or a design image', async () => {
		const tracker = new VerificationTracker();
		applyEdit(tracker);
		assert.equal(await designSpecFinishNote({ tracker, host: new MemoryHost('/repo') }), undefined);
		tracker.afterTool('edit', { path: 'src/Card.tsx', old: '', new: 'x' }, 'ok', false);
		assert.equal(await designSpecFinishNote({ tracker, host: new MemoryHost('/repo') }), undefined);
		assert.equal(DEFAULT_DESIGN_SPEC_PATH, 'design-spec.png');
		assert.equal(designSpecPath('/repo').includes(`${path.sep}.teenva${path.sep}`), false);
	});
});
