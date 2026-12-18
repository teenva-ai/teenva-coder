import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { DiskHost } from '../src/disk-host.ts';
import {
	acquireEditSlot,
	activeEditSubagents,
	editSubagentLimit,
	editSubagentsEnabled,
	formatEditResult,
	planPatchApply,
	releaseEditSlot,
	type EditSubagentResult,
} from '../src/edit-subagent.ts';
import { MemoryHost } from '../src/memory-host.ts';
import { runAgent } from '../src/runtime.ts';
import { SubagentRegistry } from '../src/subagents.ts';
import type { AgentMode, AgentModel, ModelProfile, ModelRequest, ModelResponse } from '../src/types.ts';

const profile: ModelProfile = { id: 'teenva-ai', vision: false, maxInputTokens: 128_000, maxOutputTokens: 16_000 };

function git(cwd: string, ...args: string[]): string {
	// Test setup only: a throwaway repository inside a temp directory.
	return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' });
}

let base = '';
let repo = '';

function makeRepo(): void {
	base = mkdtempSync(path.join(tmpdir(), 'edit-subagent-'));
	repo = path.join(base, 'repo');
	mkdirSync(repo);
	git(repo, 'init', '-q');
	writeFileSync(path.join(repo, 'a.ts'), 'export const a = 1;\n');
	writeFileSync(path.join(repo, 'b.ts'), 'export const b = 2;\n');
	writeFileSync(path.join(repo, 'gone.ts'), 'export const gone = 3;\n');
	git(repo, 'add', '-A');
	git(repo, 'commit', '-q', '-m', 'init');
}

function leftovers(): string[] {
	const dir = path.join(base, '.teenva-worktrees');
	return existsSync(dir) ? readdirSync(dir) : [];
}

function lastToolContent(request: ModelRequest, name: string): string {
	const found = [...request.messages].reverse().find(message => message.role === 'tool' && message.name === name);
	return found?.content ?? '';
}

function toolCount(request: ModelRequest): number {
	return request.messages.filter(message => message.role === 'tool').length;
}

interface Scenario {
	/** Called with the parent's view of the edit result, before the parent applies. */
	beforeApply?: () => void;
	check?: string;
	apply?: boolean;
	childFails?: boolean;
}

async function runScenario(host: DiskHost, scenario: Scenario, mode: AgentMode = 'agent') {
	const seen: { taskResult: string; applyResult: string; childRoots: string[]; childTools: string[][] } = {
		taskResult: '', applyResult: '', childRoots: [], childTools: [],
	};
	const model: AgentModel = {
		async complete(request) {
			if (request.profile === 'edit') {
				seen.childTools.push(request.tools.map(tool => tool.name));
				if (scenario.childFails) {
					throw new Error('child model exploded');
				}
				const step = toolCount(request);
				const first = request.messages.find(message => message.role === 'user')?.content ?? '';
				seen.childRoots.push(first);
				if (step === 0) {
					return { toolCalls: [{ id: 'e1', name: 'edit', input: { path: 'a.ts', old: 'a = 1', new: 'a = 10' } }] };
				}
				if (step === 1) {
					return { toolCalls: [{ id: 'e2', name: 'edit', input: { path: 'c.ts', replacements: [{ old: '', new: 'export const c = 3;\n' }] } }] };
				}
				if (step === 2) {
					return { toolCalls: [{ id: 'e3', name: 'edit', input: { path: '../../escape.txt', replacements: [{ old: '', new: 'nope' }] } }] };
				}
				if (step === 3) {
					return { toolCalls: [{ id: 'e4', name: 'delete_file', input: { path: 'gone.ts' } }] };
				}
				return { toolCalls: [{ id: 'f', name: 'finish', input: { summary: 'bumped a, added c, removed gone' } }] };
			}
			const applied = request.messages.some(message => message.name === 'apply_task_patch');
			if (!request.messages.some(message => message.name === 'task')) {
				return { toolCalls: [{ id: 't', name: 'task', input: { profile: 'edit', prompt: 'bump a to 10', ...(scenario.check ? { check: scenario.check } : {}) } }] };
			}
			seen.taskResult = lastToolContent(request, 'task');
			if (scenario.apply && !applied) {
				scenario.beforeApply?.();
				return { toolCalls: [{ id: 'p', name: 'apply_task_patch', input: { id: 'sub-1' } }] };
			}
			seen.applyResult = lastToolContent(request, 'apply_task_patch');
			return { text: 'done' } satisfies ModelResponse;
		},
	};
	const result = await runAgent({
		profile,
		host,
		mode,
		model,
		backoff: async () => {},
		userMessage: 'delegate an edit',
		approve: async () => true,
		subagents: new SubagentRegistry(),
	});
	return { seen, result };
}

describe('edit subagents', () => {
	beforeEach(() => {
		makeRepo();
		delete process.env.TEENVA_EDIT_SUBAGENTS;
		delete process.env.TEENVA_EDIT_WORKTREES_MAX;
		delete process.env.TEENVA_EDIT_SUBAGENTS_MAX;
	});
	afterEach(() => {
		delete process.env.TEENVA_EDIT_SUBAGENTS;
		delete process.env.TEENVA_EDIT_WORKTREES_MAX;
		delete process.env.TEENVA_EDIT_SUBAGENTS_MAX;
		while (activeEditSubagents() > 0) {
			releaseEditSlot();
		}
		rmSync(base, { recursive: true, force: true });
	});

	it('runs in a real worktree, returns patch + files + check, leaves the parent alone until applied, and cleans up', async () => {
		const host = new DiskHost(repo);
		const { seen } = await runScenario(host, { check: 'test -f c.ts && grep -q "a = 10" a.ts' });
		// The parent tree is untouched and no checkout is left behind.
		assert.equal(readFileSync(path.join(repo, 'a.ts'), 'utf8'), 'export const a = 1;\n');
		assert.equal(existsSync(path.join(repo, 'c.ts')), false);
		assert.equal(existsSync(path.join(repo, 'gone.ts')), true);
		assert.equal(existsSync(path.join(base, 'escape.txt')), false);
		assert.equal(existsSync(path.join(base, '..', 'escape.txt')), false);
		assert.deepEqual(leftovers(), []);
		// The structured result.
		assert.match(seen.taskResult, /Subagent sub-1 \(edit/);
		assert.match(seen.taskResult, /Summary: bumped a, added c, removed gone/);
		assert.match(seen.taskResult, /Files changed \(3\): .*M a\.ts/);
		assert.match(seen.taskResult, /A c\.ts/);
		assert.match(seen.taskResult, /D gone\.ts/);
		assert.match(seen.taskResult, /Check: `test -f c\.ts[^`]*` passed/);
		assert.match(seen.taskResult, /\+export const a = 10;/);
		assert.match(seen.taskResult, /apply_task_patch/);
		assert.doesNotMatch(seen.taskResult, /\.teenva\/sessions/);
		// The child only sees its own tool set.
		assert.ok(seen.childTools[0].includes('finish'));
		assert.ok(seen.childTools[0].includes('edit'));
		assert.equal(seen.childTools[0].includes('task'), false);
		assert.equal(seen.childTools[0].includes('apply_task_patch'), false);
	});

	it('applies the patch back after a conflict check', async () => {
		const host = new DiskHost(repo);
		const { seen } = await runScenario(host, { apply: true });
		assert.match(seen.applyResult, /Applied sub-1/);
		assert.equal(readFileSync(path.join(repo, 'a.ts'), 'utf8'), 'export const a = 10;\n');
		assert.equal(readFileSync(path.join(repo, 'c.ts'), 'utf8'), 'export const c = 3;\n');
		assert.equal(existsSync(path.join(repo, 'gone.ts')), false);
		assert.deepEqual(leftovers(), []);
	});

	it('refuses to apply over the parent\'s uncommitted edits and writes nothing', async () => {
		const host = new DiskHost(repo);
		const { seen } = await runScenario(host, {
			apply: true,
			beforeApply: () => writeFileSync(path.join(repo, 'a.ts'), 'export const a = 1; // my local edit\n'),
		});
		assert.match(seen.applyResult, /apply_task_patch refused, nothing was written/);
		assert.match(seen.applyResult, /a\.ts: has edits here/);
		assert.equal(readFileSync(path.join(repo, 'a.ts'), 'utf8'), 'export const a = 1; // my local edit\n');
		assert.equal(existsSync(path.join(repo, 'c.ts')), false);
		assert.equal(existsSync(path.join(repo, 'gone.ts')), true);
	});

	it('refuses when an added file already exists here with other content', async () => {
		const host = new DiskHost(repo);
		const { seen } = await runScenario(host, {
			apply: true,
			beforeApply: () => writeFileSync(path.join(repo, 'c.ts'), 'mine\n'),
		});
		assert.match(seen.applyResult, /c\.ts: already exists here/);
		assert.equal(readFileSync(path.join(repo, 'a.ts'), 'utf8'), 'export const a = 1;\n');
	});

	it('removes the worktree when the child run errors', async () => {
		const host = new DiskHost(repo);
		const { seen } = await runScenario(host, { childFails: true });
		assert.match(seen.taskResult, /Subagent sub-1/);
		assert.deepEqual(leftovers(), []);
		assert.equal(readFileSync(path.join(repo, 'a.ts'), 'utf8'), 'export const a = 1;\n');
		assert.equal(activeEditSubagents(), 0);
	});

	it('is off with TEENVA_EDIT_SUBAGENTS=0 and creates no worktree', async () => {
		process.env.TEENVA_EDIT_SUBAGENTS = '0';
		assert.equal(editSubagentsEnabled(), false);
		const host = new DiskHost(repo);
		let created = 0;
		const original = host.createWorktree.bind(host);
		host.createWorktree = async label => {
			created += 1;
			return original(label);
		};
		const { seen } = await runScenario(host, {});
		assert.match(seen.taskResult, /Edit subagents are turned off/);
		assert.equal(created, 0);
		assert.deepEqual(leftovers(), []);
	});

	it('returns a clear refusal without git', async () => {
		const plain = path.join(base, 'plain');
		mkdirSync(plain);
		writeFileSync(path.join(plain, 'a.ts'), 'x\n');
		const { seen } = await runScenario(new DiskHost(plain), {});
		assert.match(seen.taskResult, /Edit subagent refused: edit subagents need a git repository/);
		assert.deepEqual(leftovers(), []);
		assert.equal(activeEditSubagents(), 0);
	});

	it('refuses a host that cannot create a worktree', async () => {
		const memory = new MemoryHost('/repo-edit-none');
		Object.defineProperty(memory, 'createWorktree', { value: undefined });
		const model: AgentModel = {
			async complete(request) {
				return request.messages.some(message => message.name === 'task')
					? { text: 'done' }
					: { toolCalls: [{ id: 't', name: 'task', input: { profile: 'edit', prompt: 'x' } }] };
			},
		};
		const result = await runAgent({ profile, host: memory, mode: 'agent', model, backoff: async () => {}, userMessage: 'go' });
		assert.match(result.messages.map(message => message.content).join('\n'), /need a host that can create a worktree/);
	});

	it('is not available in plan mode', async () => {
		const memory = new MemoryHost('/repo-edit-plan');
		let created = 0;
		memory.createWorktree = async () => {
			created += 1;
			return new MemoryHost('/repo-edit-plan-wt');
		};
		const model: AgentModel = {
			async complete(request) {
				return request.messages.some(message => message.name === 'task')
					? { text: 'done' }
					: { toolCalls: [{ id: 't', name: 'task', input: { profile: 'edit', prompt: 'x' } }] };
			},
		};
		const result = await runAgent({ profile, host: memory, mode: 'plan', model, backoff: async () => {}, userMessage: 'go' });
		assert.match(result.messages.map(message => message.content).join('\n'), /not available in plan mode/);
		assert.equal(created, 0);
	});

	it('caps concurrent edit subagents and the number of checkouts', async () => {
		const host = new DiskHost(repo);
		assert.equal(editSubagentLimit(), 2);
		assert.equal(acquireEditSlot(), true);
		assert.equal(acquireEditSlot(), true);
		assert.equal(acquireEditSlot(), false);
		const capped = await runScenario(host, {});
		assert.match(capped.seen.taskResult, /2 edit subagents are already running/);
		releaseEditSlot();
		releaseEditSlot();

		mkdirSync(path.join(base, '.teenva-worktrees', 'old-1'), { recursive: true });
		process.env.TEENVA_EDIT_WORKTREES_MAX = '1';
		const full = await runScenario(host, {});
		assert.match(full.seen.taskResult, /1 worktree checkouts already exist/);
		assert.deepEqual(leftovers(), ['old-1']);
	});

	it('refuses background edit subagents and resume', async () => {
		const memory = new MemoryHost('/repo-edit-bg');
		const registry = new SubagentRegistry();
		const model: AgentModel = {
			async complete(request) {
				const tools = request.messages.filter(message => message.role === 'tool').length;
				if (tools === 0) {
					return { toolCalls: [{ id: 't', name: 'task', input: { profile: 'edit', prompt: 'x', background: true } }] };
				}
				if (tools === 1) {
					registry.create('edit');
					return { toolCalls: [{ id: 'r', name: 'resume_task', input: { id: 'sub-1', prompt: 'again' } }] };
				}
				return { text: 'done' };
			},
		};
		const result = await runAgent({ profile, host: memory, mode: 'agent', model, backoff: async () => {}, userMessage: 'go', subagents: registry });
		const body = result.messages.map(message => message.content).join('\n');
		assert.match(body, /run in the foreground/);
		assert.match(body, /is an edit subagent/);
	});

	it('skips binary files and caps the patch text', async () => {
		const host = new DiskHost(repo);
		const worktree = await host.createWorktree('unit');
		try {
			writeFileSync(path.join(worktree.workspaceRoot, 'blob.bin'), Buffer.from([0, 1, 2, 3, 0, 255]));
			writeFileSync(path.join(worktree.workspaceRoot, 'big.ts'), `${'export const x = 1;\n'.repeat(3_000)}`);
			const { collectEditChanges, EDIT_PATCH_CAP } = await import('../src/edit-subagent.ts');
			const collected = await collectEditChanges(worktree);
			assert.equal(collected.ok, true);
			if (collected.ok) {
				assert.ok(collected.skipped.some(line => /blob\.bin: binary/.test(line)));
				assert.deepEqual(collected.files.map(file => file.path), ['big.ts']);
				assert.equal(collected.patchTruncated, true);
				assert.ok(collected.patch.length <= EDIT_PATCH_CAP);
			}
		} finally {
			await host.removeWorktree(worktree);
		}
		assert.deepEqual(leftovers(), []);
	});
});

describe('edit subagent helpers', () => {
	it('plans writes, already-applied files and conflicts', async () => {
		const files = [
			{ path: 'm.ts', status: 'M' as const, base: 'old', next: 'new' },
			{ path: 'same.ts', status: 'M' as const, base: 'old', next: 'new' },
			{ path: 'edited.ts', status: 'M' as const, base: 'old', next: 'new' },
			{ path: 'add.ts', status: 'A' as const, base: null, next: 'x' },
			{ path: 'del.ts', status: 'D' as const, base: 'old', next: null },
			{ path: 'missing.ts', status: 'M' as const, base: 'old', next: 'new' },
		];
		const disk: Record<string, string> = { 'm.ts': 'old', 'same.ts': 'new', 'edited.ts': 'mine', 'del.ts': 'old' };
		const plan = await planPatchApply(files, async relative => disk[relative] ?? null);
		assert.deepEqual(plan.writes.map(file => file.path), ['m.ts', 'add.ts', 'del.ts']);
		assert.deepEqual(plan.satisfied, ['same.ts']);
		assert.equal(plan.conflicts.length, 2);
		assert.match(plan.conflicts[0], /edited\.ts/);
		assert.match(plan.conflicts[1], /missing\.ts: was deleted or moved/);
	});

	it('formats a result with check state and the apply hint', () => {
		const result: EditSubagentResult = {
			summary: 'did it',
			patch: 'diff --git a/a b/a\n',
			patchTruncated: false,
			files: [{ path: 'a', status: 'M', base: 'x', next: 'y' }],
			skipped: ['img.png: binary file'],
			check: { command: 'npm test', exitCode: 1, output: '$ npm test\nexit 1\nboom' },
			interrupted: false,
			applied: false,
		};
		const text = formatEditResult('sub-9', result);
		assert.match(text, /Check: `npm test` failed \(exit 1\)/);
		assert.match(text, /Not carried back: img\.png: binary file/);
		assert.match(text, /apply_task_patch with id sub-9/);
	});
});
