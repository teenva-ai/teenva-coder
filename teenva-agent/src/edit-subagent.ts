import { readdir } from 'node:fs/promises';
import path from 'node:path';
import type { TeenvaHost } from './types.ts';

/**
 * Edit (implement) subagents. The child runs in a detached git worktree (`worktree.ts`), edits and runs
 * checks there, and the parent gets back a summary, a capped patch, the changed files and a check result.
 * Nothing reaches the parent workspace until the parent calls `apply_task_patch`, which refuses on conflict.
 */

/** The patch text shown to the parent. The per-file records below are what `apply_task_patch` writes. */
export const EDIT_PATCH_CAP = 24_000;
/** A file larger than this is listed but not carried back. */
export const EDIT_FILE_CAP = 200_000;
export const EDIT_MAX_FILES = 40;
export const EDIT_CHECK_OUTPUT_CAP = 3_000;
const DEFAULT_CONCURRENT = 2;
const MAX_CONCURRENT = 4;
const DEFAULT_WORKTREE_LIMIT = 8;

export const EDIT_SUBAGENT_BRIEF = [
	'You are an edit subagent. You work in an isolated checkout of the repository, not in the main workspace.',
	'Read, search, edit and run checks only inside this checkout. Other paths are refused.',
	'Your changes are returned to the parent as a patch. The parent decides whether to apply it, so make the smallest complete change.',
	'Run the relevant check (test, typecheck or lint) before you finish when the project has one. The checkout has no installed dependencies unless they are tracked.',
	'Finish by calling finish with a short summary of what you changed and what you checked.',
].join('\n');

/** TEENVA_EDIT_SUBAGENTS=0 turns edit subagents off. They also need a host that can create a worktree. */
export function editSubagentsEnabled(env: Record<string, string | undefined> = process.env): boolean {
	return env.TEENVA_EDIT_SUBAGENTS !== '0';
}

export function editSubagentLimit(env: Record<string, string | undefined> = process.env): number {
	const value = Number(env.TEENVA_EDIT_SUBAGENTS_MAX);
	if (!Number.isFinite(value) || value < 1) {
		return DEFAULT_CONCURRENT;
	}
	return Math.min(MAX_CONCURRENT, Math.floor(value));
}

export function editWorktreeLimit(env: Record<string, string | undefined> = process.env): number {
	const value = Number(env.TEENVA_EDIT_WORKTREES_MAX);
	if (!Number.isFinite(value) || value < 1) {
		return DEFAULT_WORKTREE_LIMIT;
	}
	return Math.min(64, Math.floor(value));
}

let activeEdits = 0;

/** A process-wide slot, because the checkouts live on disk. Returns false at the cap. */
export function acquireEditSlot(limit = editSubagentLimit()): boolean {
	if (activeEdits >= limit) {
		return false;
	}
	activeEdits += 1;
	return true;
}

export function releaseEditSlot(): void {
	activeEdits = Math.max(0, activeEdits - 1);
}

export function activeEditSubagents(): number {
	return activeEdits;
}

/** Checkouts already beside the repository (this run's, other runs', and leftovers). 0 when the folder does not exist. */
export async function countWorktreeCheckouts(repoRoot: string): Promise<number> {
	const parent = path.join(path.dirname(path.resolve(repoRoot)), '.teenva-worktrees');
	try {
		const entries = await readdir(parent, { withFileTypes: true });
		return entries.filter(entry => entry.isDirectory()).length;
	} catch {
		return 0;
	}
}

export interface EditFileChange {
	/** Relative to the repository root, with forward slashes. */
	path: string;
	status: 'M' | 'A' | 'D';
	/** HEAD content the checkout started from. null when the file was added. */
	base: string | null;
	/** Content in the checkout. null when the file was deleted. */
	next: string | null;
}

export interface EditCheckResult {
	command: string;
	exitCode?: number;
	output: string;
}

export interface EditSubagentResult {
	summary: string;
	/** Unified diff against the checkout's base commit, capped. */
	patch: string;
	patchTruncated: boolean;
	files: EditFileChange[];
	/** Changed paths that cannot be carried back, with the reason. */
	skipped: string[];
	check?: EditCheckResult;
	interrupted: boolean;
	applied: boolean;
}

const GIT_QUIET = ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', '-c', 'core.quotepath=off'];
const SCOPE = ['--', '.', ':(exclude).teenva'];

async function git(host: TeenvaHost, args: string[]): Promise<{ exitCode: number; output: string }> {
	if (!host.runArgv) {
		return { exitCode: 1, output: 'this host cannot run git with an argument list' };
	}
	return host.runArgv('git', [...GIT_QUIET, ...args], host.workspaceRoot);
}

function nulFields(text: string): string[] {
	return text.split('\0').filter(field => field.length > 0);
}

/** What the child changed in its checkout, measured against the commit the checkout started from. */
export async function collectEditChanges(host: TeenvaHost): Promise<
	| { ok: true; patch: string; patchTruncated: boolean; files: EditFileChange[]; skipped: string[] }
	| { ok: false; error: string }
> {
	const added = await git(host, ['add', '-A', ...SCOPE]);
	if (added.exitCode !== 0) {
		return { ok: false, error: `could not read the checkout changes: ${added.output.trim().slice(0, 300)}` };
	}
	const names = await git(host, ['diff', '--cached', '--name-status', '-z', '--no-renames', 'HEAD', ...SCOPE]);
	if (names.exitCode !== 0) {
		return { ok: false, error: `could not list the checkout changes: ${names.output.trim().slice(0, 300)}` };
	}
	const numstat = await git(host, ['diff', '--cached', '--numstat', '-z', '--no-renames', 'HEAD', ...SCOPE]);
	const binary = new Set<string>();
	if (numstat.exitCode === 0) {
		for (const field of nulFields(numstat.output)) {
			const parts = field.split('\t');
			if (parts.length >= 3 && parts[0] === '-' && parts[1] === '-') {
				binary.add(parts.slice(2).join('\t'));
			}
		}
	}

	const entries: Array<{ status: string; file: string }> = [];
	const fields = nulFields(names.output);
	for (let index = 0; index + 1 < fields.length; index += 2) {
		entries.push({ status: fields[index], file: fields[index + 1] });
	}

	const files: EditFileChange[] = [];
	const skipped: string[] = [];
	for (const entry of entries) {
		if (files.length >= EDIT_MAX_FILES) {
			skipped.push(`${entry.file}: more than ${EDIT_MAX_FILES} changed files`);
			continue;
		}
		if (entry.status !== 'M' && entry.status !== 'A' && entry.status !== 'D') {
			skipped.push(`${entry.file}: change type ${entry.status} is not carried back`);
			continue;
		}
		if (binary.has(entry.file)) {
			skipped.push(`${entry.file}: binary file`);
			continue;
		}
		const status = entry.status;
		let base: string | null = null;
		let next: string | null = null;
		if (status !== 'A') {
			const blob = await git(host, ['cat-file', 'blob', `HEAD:${entry.file}`]);
			if (blob.exitCode !== 0) {
				skipped.push(`${entry.file}: base content could not be read`);
				continue;
			}
			base = blob.output;
		}
		if (status !== 'D') {
			try {
				next = await host.readFile(path.join(host.workspaceRoot, entry.file));
			} catch {
				skipped.push(`${entry.file}: could not be read from the checkout`);
				continue;
			}
		}
		const text = `${base ?? ''}${next ?? ''}`;
		if (text.includes('\0') || text.includes('\uFFFD')) {
			skipped.push(`${entry.file}: not valid UTF-8 text`);
			continue;
		}
		if ((base?.length ?? 0) > EDIT_FILE_CAP || (next?.length ?? 0) > EDIT_FILE_CAP) {
			skipped.push(`${entry.file}: larger than ${EDIT_FILE_CAP} characters`);
			continue;
		}
		files.push({ path: entry.file, status, base, next });
	}

	let patch = '';
	let patchTruncated = false;
	if (files.length > 0 || skipped.length > 0) {
		const diff = await git(host, ['diff', '--cached', '--no-color', '--no-renames', 'HEAD', ...SCOPE]);
		patch = diff.exitCode === 0 ? diff.output : '(patch text is too large to show; the file records are intact)\n';
		if (patch.length > EDIT_PATCH_CAP) {
			patch = patch.slice(0, EDIT_PATCH_CAP);
			patchTruncated = true;
		}
	}
	return { ok: true, patch, patchTruncated, files, skipped };
}

export function formatEditResult(id: string, result: EditSubagentResult): string {
	const lines = [`Subagent ${id} (edit, isolated checkout; this workspace is unchanged)`];
	lines.push(`Summary: ${result.summary || '(no summary)'}`);
	if (result.interrupted) {
		lines.push('Status: interrupted before it finished. Review the patch before using it.');
	}
	if (result.files.length === 0) {
		lines.push('Files changed: none');
	} else {
		lines.push(`Files changed (${result.files.length}): ${result.files.map(file => `${file.status} ${file.path}`).join(', ')}`);
	}
	for (const note of result.skipped) {
		lines.push(`Not carried back: ${note}`);
	}
	if (result.check) {
		const verdict = result.check.exitCode === 0 ? 'passed' : result.check.exitCode === undefined ? 'not run' : `failed (exit ${result.check.exitCode})`;
		lines.push(`Check: \`${result.check.command}\` ${verdict}`);
		if (result.check.output.trim()) {
			lines.push(result.check.output.trim().slice(-EDIT_CHECK_OUTPUT_CAP));
		}
	} else {
		lines.push('Check: none requested');
	}
	if (result.patch) {
		lines.push(`Patch${result.patchTruncated ? ` (first ${EDIT_PATCH_CAP} characters)` : ''}:`, '```diff', result.patch.trimEnd(), '```');
	}
	if (result.files.length > 0) {
		lines.push(`To keep it, call apply_task_patch with id ${id}. It refuses if a file here changed since the checkout was made.`);
	}
	return lines.join('\n');
}

export interface PatchPlan {
	writes: EditFileChange[];
	/** Already identical to the patch result. */
	satisfied: string[];
	conflicts: string[];
}

/** Compare each file in the parent workspace with the checkout's base. Nothing is written here. */
export async function planPatchApply(
	files: readonly EditFileChange[],
	read: (relative: string) => Promise<string | null>,
): Promise<PatchPlan> {
	const plan: PatchPlan = { writes: [], satisfied: [], conflicts: [] };
	for (const file of files) {
		const current = await read(file.path);
		if (current === file.next) {
			plan.satisfied.push(file.path);
		} else if (current === file.base) {
			plan.writes.push(file);
		} else if (current === null) {
			plan.conflicts.push(`${file.path}: was deleted or moved in this workspace`);
		} else if (file.base === null) {
			plan.conflicts.push(`${file.path}: already exists here with different content`);
		} else {
			plan.conflicts.push(`${file.path}: has edits here that the checkout did not start from`);
		}
	}
	return plan;
}
