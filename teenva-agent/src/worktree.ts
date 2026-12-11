import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** A detached checkout beside the repository. The parent tree is not the worktree path. */
export async function addGitWorktree(repoRoot: string, label: string): Promise<string> {
	const safe = label.replace(/[^a-zA-Z0-9_-]/g, '') || 'attempt';
	const parent = path.join(path.dirname(path.resolve(repoRoot)), '.teenva-worktrees');
	await mkdir(parent, { recursive: true });
	const dir = await mkdtemp(path.join(parent, `${safe}-`));
	try {
		await execFileAsync('git', ['-C', repoRoot, 'worktree', 'add', '--detach', dir, 'HEAD'], { timeout: 60_000 });
	} catch (error) {
		await rm(dir, { recursive: true, force: true });
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(`best_of_n needs a git repository. ${message}`);
	}
	return dir;
}

export async function removeGitWorktree(repoRoot: string, worktreePath: string): Promise<void> {
	try {
		await execFileAsync('git', ['-C', repoRoot, 'worktree', 'remove', '--force', worktreePath], { timeout: 60_000 });
	} catch {
		await rm(worktreePath, { recursive: true, force: true });
	}
}
