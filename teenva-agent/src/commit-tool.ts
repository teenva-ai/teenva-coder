import path from 'node:path';
import { proposeCommitMessage, validateConventionalCommit } from './commit-message.ts';
import { refusedText } from './refusals.ts';
import { safeRelativePath } from './test-tool.ts';

/**
 * `commit_message` reads a diff and proposes or checks a Conventional Commits message. It never commits.
 * `git_commit` stages the named files and commits them with a validated message, only after the user approves.
 * Both use argv arrays, so message text and paths are never shell text.
 */

const DIFF_CAP = 200_000;
const OUTPUT_CAP = 6_000;

export interface CommitDeps {
	root: string;
	mode: string;
	runArgv?: (file: string, args: string[], cwd: string) => Promise<{ exitCode: number; output: string }>;
	approve?: (action: string) => Promise<boolean>;
	/** Absolute paths written in this run. */
	filesWritten: Iterable<string>;
}

export interface CommitOutcome {
	success: boolean;
	output: string;
}

function describe(validation: ReturnType<typeof validateConventionalCommit>): string {
	return validation.valid ? 'Valid Conventional Commits message.' : `Invalid message:\n${validation.errors.map(error => `- ${error}`).join('\n')}`;
}

export async function commitMessageTool(input: Record<string, unknown>, deps: CommitDeps): Promise<CommitOutcome> {
	if (typeof input.message === 'string' && input.message.trim().length > 0) {
		const validation = validateConventionalCommit(input.message);
		return { success: validation.valid, output: describe(validation) };
	}
	const summary = typeof input.summary === 'string' ? input.summary.trim().slice(0, 500) : undefined;
	let diff = typeof input.diff === 'string' ? input.diff.slice(0, DIFF_CAP) : '';
	if (!diff.trim()) {
		if (!deps.runArgv) {
			return { success: false, output: 'This host cannot read the diff. Pass diff text.' };
		}
		const staged = await deps.runArgv('git', ['diff', '--cached', '--no-color'], deps.root);
		diff = staged.exitCode === 0 ? staged.output : '';
		if (!diff.trim()) {
			const working = await deps.runArgv('git', ['diff', '--no-color'], deps.root);
			diff = working.exitCode === 0 ? working.output : '';
		}
	}
	if (!diff.trim()) {
		return { success: false, output: 'No staged or working-tree changes to describe. Pass diff text or a summary of the change.' };
	}
	const proposal = proposeCommitMessage({ diff: diff.slice(0, DIFF_CAP), summary });
	const check = validateConventionalCommit(proposal.message);
	const lines = [
		'Proposed commit message (a heuristic; fix the type, scope or subject if it does not fit):',
		'',
		proposal.message,
		'',
		`type ${proposal.type}${proposal.scope ? `, scope ${proposal.scope}` : ''}${proposal.breaking ? ', breaking' : ''}; ${proposal.files.length} file(s)`,
		...proposal.notes,
	];
	if (!check.valid) {
		lines.push(describe(check));
	}
	return { success: true, output: lines.join('\n').slice(0, OUTPUT_CAP) };
}

export async function gitCommitTool(input: Record<string, unknown>, deps: CommitDeps): Promise<CommitOutcome> {
	if (deps.mode === 'ask' || deps.mode === 'plan') {
		return { success: false, output: `git_commit is not available in ${deps.mode} mode` };
	}
	const message = typeof input.message === 'string' ? input.message.replace(/\r\n/g, '\n').trim() : '';
	const validation = validateConventionalCommit(message);
	if (!validation.valid) {
		return { success: false, output: `git_commit refused. ${describe(validation)}` };
	}
	const requested = Array.isArray(input.files) ? input.files : [];
	const relative: string[] = [];
	if (requested.length === 0) {
		for (const written of deps.filesWritten) {
			const rel = path.relative(deps.root, written).split(path.sep).join('/');
			const safe = safeRelativePath(rel);
			if (safe) {
				relative.push(safe);
			}
		}
	}
	for (const item of requested) {
		const safe = typeof item === 'string' ? safeRelativePath(item) : undefined;
		if (!safe) {
			return { success: false, output: `git_commit refused ${JSON.stringify(item)}: files must be workspace-relative paths that do not start with "-"` };
		}
		relative.push(safe);
	}
	const files = [...new Set(relative)].slice(0, 100);
	if (files.length === 0) {
		return { success: false, output: 'git_commit needs files: name the paths to commit. Nothing was written in this run.' };
	}
	if (!deps.runArgv) {
		return { success: false, output: 'This host cannot run git commands.' };
	}
	const header = message.split('\n')[0]!;
	const approved = deps.approve ? await deps.approve(`commit ${files.length} file(s) with message "${header}": ${files.slice(0, 5).join(', ')}${files.length > 5 ? ', ...' : ''}`) : false;
	if (!approved) {
		return { success: false, output: refusedText('git_commit', !!deps.approve) };
	}
	const add = await deps.runArgv('git', ['add', '--', ...files], deps.root);
	if (add.exitCode !== 0) {
		return { success: false, output: `git add failed:\n${add.output.slice(0, OUTPUT_CAP)}` };
	}
	// The pathspec limits the commit to these files even when the index holds other staged changes.
	const commit = await deps.runArgv('git', ['commit', '-m', message, '--', ...files], deps.root);
	return { success: commit.exitCode === 0, output: `${commit.exitCode === 0 ? 'Committed' : 'git commit failed'}: ${header}\n${commit.output.slice(0, OUTPUT_CAP)}` };
}
