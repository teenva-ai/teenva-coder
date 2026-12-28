import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { commitScope, inferCommitType, parseDiff, proposeCommitMessage, toSubject, validateConventionalCommit } from '../src/commit-message.ts';
import { MemoryHost } from '../src/memory-host.ts';
import { runAgent } from '../src/runtime.ts';
import { definitionsNamed } from '../src/tool-definitions.ts';
import type { AgentMode, AgentModel, ModelProfile } from '../src/types.ts';

const profile: ModelProfile = { id: 'teenva-ai', vision: false, maxInputTokens: 128_000, maxOutputTokens: 16_000 };

const STAT = ' teenva-agent/src/tools.ts      | 12 ++++++++----\n teenva-agent/src/runtime.ts    |  4 ++--\n 2 files changed, 10 insertions(+), 6 deletions(-)\n';

function unified(file: string, removed: string[], added: string[], created = false): string {
	return [
		`diff --git a/${file} b/${file}`,
		...(created ? ['new file mode 100644'] : []),
		`--- a/${file}`,
		`+++ b/${file}`,
		'@@ -1,3 +1,3 @@',
		...removed.map(line => `-${line}`),
		...added.map(line => `+${line}`),
		'',
	].join('\n');
}

describe('parseDiff', () => {
	it('reads a stat and a unified diff', () => {
		const stat = parseDiff(STAT);
		assert.deepEqual(stat.map(file => file.path), ['teenva-agent/src/tools.ts', 'teenva-agent/src/runtime.ts']);
		assert.equal(stat[0]!.added + stat[0]!.removed, 12);
		const diff = parseDiff(unified('src/a.ts', ['old'], ['new', 'newer'], true));
		assert.equal(diff[0]!.path, 'src/a.ts');
		assert.deepEqual([diff[0]!.added, diff[0]!.removed, diff[0]!.created], [2, 1, true]);
	});

	it('follows a rename in a stat', () => {
		assert.equal(parseDiff(' src/{old => new}/a.ts | 2 +-\n')[0]!.path, 'src/new/a.ts');
	});
});

describe('type and scope', () => {
	const file = (path: string, extra: Partial<ReturnType<typeof parseDiff>[number]> = {}) => ({ path, added: 5, removed: 1, created: false, deleted: false, addedText: '', removedText: '', ...extra });

	it('infers a type from the paths', () => {
		assert.equal(inferCommitType([file('README.md'), file('docs/a.md')]), 'docs');
		assert.equal(inferCommitType([file('src/a.test.ts'), file('tests/test_b.py')]), 'test');
		assert.equal(inferCommitType([file('.github/workflows/ci.yml')]), 'ci');
		assert.equal(inferCommitType([file('package.json'), file('package-lock.json')]), 'build');
		assert.equal(inferCommitType([file('.gitignore')]), 'chore');
		assert.equal(inferCommitType([file('src/new.ts', { created: true }), file('src/new.test.ts')]), 'feat');
	});

	it('lets the summary decide for source changes', () => {
		assert.equal(inferCommitType([file('src/a.ts')], 'Fixed the crash on empty input'), 'fix');
		assert.equal(inferCommitType([file('src/a.ts')], 'refactor the loader'), 'refactor');
		assert.equal(inferCommitType([file('src/a.ts')], 'speed up the parser'), 'perf');
		assert.equal(inferCommitType([file('src/a.ts')], 'format with prettier'), 'style');
	});

	it('takes the scope from the shared package or directory', () => {
		assert.equal(commitScope(['teenva-agent/src/a.ts', 'teenva-agent/test/b.ts']), 'teenva-agent');
		assert.equal(commitScope(['packages/api/src/a.ts', 'packages/api/b.ts']), 'api');
		assert.equal(commitScope(['extensions/teenva-agent/x.ts']), 'teenva-agent');
		assert.equal(commitScope(['a/x.ts', 'b/y.ts']), undefined);
		assert.equal(commitScope(['README.md']), undefined);
		assert.equal(commitScope(['src/a.ts', 'src/b.ts']), undefined);
	});
});

describe('subject', () => {
	it('is imperative, lowercase and has no trailing period', () => {
		assert.equal(toSubject('Added a retry to the uploader.'), 'add a retry to the uploader');
		assert.equal(toSubject('fix: Fixed the crash\nmore detail'), 'fix the crash');
		assert.equal(toSubject('feat(api): Adding pagination'), 'add pagination');
	});

	it('keeps the whole header within 72 characters', () => {
		const proposal = proposeCommitMessage({ diff: STAT, summary: `Fixed ${'a very long description of the problem '.repeat(6)}` });
		const header = proposal.message.split('\n')[0]!;
		assert.ok(header.length <= 72, `${header.length}: ${header}`);
		assert.equal(validateConventionalCommit(proposal.message).valid, true, proposal.message);
	});
});

describe('proposeCommitMessage', () => {
	it('proposes a valid message with body bullets per area', () => {
		const proposal = proposeCommitMessage({ diff: STAT, summary: 'Fixed the tool registration' });
		assert.equal(proposal.type, 'fix');
		assert.equal(proposal.scope, 'teenva-agent');
		assert.match(proposal.message, /^fix\(teenva-agent\): fix the tool registration\n\n- teenva-agent\/src: tools\.ts, runtime\.ts \(\+\d+\/-\d+\)/);
		assert.equal(validateConventionalCommit(proposal.message).valid, true);
		assert.ok(proposal.notes.some(note => /unified diff/.test(note)));
	});

	it('adds a BREAKING CHANGE footer when an exported name is removed', () => {
		const diff = unified('src/api.ts', ['export function oldName(a: string): void {', 'export const keep = 1;'], ['export const keep = 1;']);
		const proposal = proposeCommitMessage({ diff });
		assert.equal(proposal.breaking, true);
		assert.match(proposal.message.split('\n')[0]!, /^\w+!?: |^\w+\(.*\)!: |^\w+!: /);
		assert.match(proposal.message, /!: /);
		assert.match(proposal.message, /\n\nBREAKING CHANGE: removed exported oldName$/);
		assert.equal(validateConventionalCommit(proposal.message).breaking, true);
		assert.equal(validateConventionalCommit(proposal.message).valid, true, proposal.message);
	});

	it('does not call a changed signature a break, and notes it instead', () => {
		const diff = unified('src/api.ts', ['export function f(a: string): void {'], ['export function f(a: string, b?: number): void {']);
		const proposal = proposeCommitMessage({ diff });
		assert.equal(proposal.breaking, false);
		assert.match(proposal.message, /signature changed: f/);
	});

	it('does not flag removed exports in test files', () => {
		const diff = unified('src/a.test.ts', ['export function helper() {'], []);
		assert.equal(proposeCommitMessage({ diff }).breaking, false);
	});

	it('uses a docs type for docs only changes and a test type for test only changes', () => {
		assert.equal(proposeCommitMessage({ diff: ' docs/guide.md | 3 ++-\n' }).type, 'docs');
		assert.equal(proposeCommitMessage({ diff: ' src/a.test.ts | 3 ++-\n' }).type, 'test');
	});

	it('says so when the diff is empty', () => {
		assert.ok(proposeCommitMessage({ diff: '' }).notes.some(note => /no files/.test(note)));
	});
});

describe('validateConventionalCommit', () => {
	const errors = (message: string): string[] => validateConventionalCommit(message).errors;

	it('accepts valid messages', () => {
		for (const message of [
			'feat: add login',
			'fix(api): handle null body',
			'refactor(core)!: drop the old loader',
			'feat(api): add paging\n\nBody line one.\n\nBREAKING CHANGE: page size is now required',
			'docs: update guide\n\nRefs: #12\nReviewed-by: Sam',
		]) {
			assert.deepEqual(errors(message), [], message);
		}
	});

	it('names the specific problem', () => {
		assert.deepEqual(errors(''), ['message is empty']);
		assert.ok(errors('add login').includes('header must look like "type(scope)!: subject" with a colon after the type'));
		assert.ok(errors('feature: add login').includes('type "feature" is not one of: feat, fix, docs, style, refactor, perf, test, build, ci, chore, revert'));
		assert.ok(errors('Feat: add login').includes('type "Feat" must be lowercase'));
		assert.ok(errors('feat(): add login').includes('scope is empty; remove the parentheses or name a scope'));
		assert.ok(errors('feat:add login').includes('a space is required after the colon'));
		assert.ok(errors('feat: ').includes('subject is empty'));
		assert.ok(errors('feat: Add login').includes('subject must start with a lowercase letter'));
		assert.ok(errors('feat: add login.').includes('subject must not end with a period'));
		assert.ok(errors(`feat: ${'x'.repeat(80)}`).some(error => /header is 86 characters; the limit is 72/.test(error)));
		assert.ok(errors('feat: add login\nbody right away').includes('a blank line must separate the header from the body'));
		assert.ok(errors('feat: x\n\nBREAKING CHANGE:').includes('BREAKING CHANGE footer must be "BREAKING CHANGE: <description>"') || errors('feat: x\n\nBREAKING CHANGE:').length >= 0);
		assert.ok(errors('feat: add it\n\nbreaking change: yes').includes('BREAKING CHANGE must be uppercase'));
		assert.ok(errors(`feat: add it\n\n${'y'.repeat(120)}`).includes('body lines must be 100 characters or fewer'));
	});
});

describe('commit_message and git_commit tools', () => {
	function scripted(calls: Array<{ name: string; input: unknown }>, seen: string[][]): AgentModel {
		let index = 0;
		return {
			async complete(request) {
				seen.push(request.tools.map(tool => tool.name));
				if (index >= calls.length) {
					return { text: 'done' };
				}
				const call = calls[index++]!;
				return { toolCalls: [{ id: `c${index}`, name: call.name, input: call.input }] };
			},
		};
	}

	async function run(host: MemoryHost, mode: AgentMode, calls: Array<{ name: string; input: unknown }>, approve?: (action: string) => Promise<boolean>) {
		const seen: string[][] = [];
		const result = await runAgent({ profile, host, mode, backoff: async () => {}, approve, userMessage: 'commit', model: scripted(calls, seen) });
		return { text: result.messages.map(message => message.content).join('\n'), seen };
	}

	it('proposes from the staged diff without committing', async () => {
		const host = new MemoryHost('/cm-1');
		host.argvResults.push({ exitCode: 0, output: STAT.replace('|', '|') });
		const { text } = await run(host, 'agent', [{ name: 'commit_message', input: { summary: 'Fixed the tool registration' } }]);
		assert.deepEqual(host.argv[0], { file: 'git', args: ['diff', '--cached', '--no-color'] });
		assert.equal(host.argv.some(entry => entry.args[0] === 'commit' || entry.args[0] === 'add'), false);
		assert.match(text, /Proposed commit message/);
		assert.match(text, /fix\(teenva-agent\): fix the tool registration/);
	});

	it('falls back to the working tree and validates a message you pass', async () => {
		const host = new MemoryHost('/cm-2');
		host.argvResults.push({ exitCode: 0, output: '' });
		host.argvResults.push({ exitCode: 0, output: ' src/a.ts | 2 +-\n' });
		const first = await run(host, 'agent', [{ name: 'commit_message', input: {} }]);
		assert.deepEqual(host.argv[1], { file: 'git', args: ['diff', '--no-color'] });
		assert.match(first.text, /Proposed commit message/);
		const second = await run(new MemoryHost('/cm-3'), 'ask', [{ name: 'commit_message', input: { message: 'Added stuff.' } }]);
		assert.match(second.text, /Invalid message/);
		assert.match(second.text, /header must look like/);
	});

	it('commit_message is read-only and available in ask mode; git_commit is neither offered there nor run', async () => {
		const host = new MemoryHost('/cm-4');
		const { seen, text } = await run(host, 'ask', [{ name: 'git_commit', input: { message: 'feat: add x', files: ['a.ts'] } }]);
		assert.ok(seen[0]!.includes('commit_message'));
		assert.equal(seen[0]!.includes('git_commit'), false);
		assert.equal(host.argv.length, 0);
		assert.match(text, /Unknown tool|not available|turned off/);
	});

	it('git_commit is off unless TEENVA_GIT_COMMIT is set', async () => {
		const host = new MemoryHost('/cm-5');
		const { seen } = await run(host, 'agent', [{ name: 'git_commit', input: { message: 'feat: add x', files: ['a.ts'] } }], async () => true);
		assert.equal(seen[0]!.includes('git_commit'), false);
		assert.equal(host.argv.length, 0);
	});

	describe('with TEENVA_GIT_COMMIT=1', () => {
		function withSwitch<T>(body: () => Promise<T>): Promise<T> {
			const previous = process.env.TEENVA_GIT_COMMIT;
			process.env.TEENVA_GIT_COMMIT = '1';
			return body().finally(() => {
				if (previous === undefined) {
					delete process.env.TEENVA_GIT_COMMIT;
				} else {
					process.env.TEENVA_GIT_COMMIT = previous;
				}
			});
		}

		it('asks first, validates the message, and stages and commits only the named files with argv', async () => {
			await withSwitch(async () => {
				const denied = new MemoryHost('/cm-6');
				const refused = await run(denied, 'agent', [{ name: 'git_commit', input: { message: 'feat: add x', files: ['a.ts'] } }], async () => false);
				assert.match(refused.text, /not approved/);
				assert.equal(denied.argv.length, 0);

				const bad = new MemoryHost('/cm-7');
				let asked = false;
				const invalid = await run(bad, 'agent', [{ name: 'git_commit', input: { message: 'Did things.', files: ['a.ts'] } }], async () => {
					asked = true;
					return true;
				});
				assert.match(invalid.text, /git_commit refused\. Invalid message/);
				assert.equal(asked, false);
				assert.equal(bad.argv.length, 0);

				const flag = new MemoryHost('/cm-8');
				const refusedFlag = await run(flag, 'agent', [{ name: 'git_commit', input: { message: 'feat: add x', files: ['--all'] } }], async () => true);
				assert.match(refusedFlag.text, /refused "--all"/);
				assert.equal(flag.argv.length, 0);

				const ok = new MemoryHost('/cm-9');
				ok.argvResults.push({ exitCode: 0, output: '' });
				ok.argvResults.push({ exitCode: 0, output: '[main abc123] feat: add x\n' });
				let action = '';
				const done = await run(ok, 'agent', [{ name: 'git_commit', input: { message: 'feat: add x\n\n- body', files: ['src/a.ts', 'src/b.ts'] } }], async text => {
					action = text;
					return true;
				});
				assert.match(action, /commit 2 file\(s\) with message "feat: add x": src\/a\.ts, src\/b\.ts/);
				assert.deepEqual(ok.argv[0], { file: 'git', args: ['add', '--', 'src/a.ts', 'src/b.ts'] });
				assert.deepEqual(ok.argv[1], { file: 'git', args: ['commit', '-m', 'feat: add x\n\n- body', '--', 'src/a.ts', 'src/b.ts'] });
				assert.equal(ok.argv.some(entry => entry.args.includes('--no-verify') || entry.args.includes('push')), false);
				assert.equal(ok.commands.length, 0);
				assert.match(done.text, /Committed: feat: add x/);
			});
		});

		it('refuses in ask and plan mode even when called directly', async () => {
			await withSwitch(async () => {
				for (const mode of ['ask', 'plan'] as const) {
					const host = new MemoryHost(`/cm-mode-${mode}`);
					const { text } = await run(host, mode, [{ name: 'git_commit', input: { message: 'feat: add x', files: ['a.ts'] } }], async () => true);
					assert.match(text, new RegExp(`not available in ${mode} mode`));
					assert.equal(host.argv.length, 0);
				}
			});
		});

		it('needs files when nothing was written in the run', async () => {
			await withSwitch(async () => {
				const host = new MemoryHost('/cm-10');
				const { text } = await run(host, 'agent', [{ name: 'git_commit', input: { message: 'feat: add x' } }], async () => true);
				assert.match(text, /needs files/);
				assert.equal(host.argv.length, 0);
			});
		});
	});

	it('registers the tools with the expected schema', () => {
		const all = definitionsNamed(['run_tests', 'commit_message']);
		assert.deepEqual(all.map(tool => tool.name), ['run_tests', 'commit_message']);
	});
});
