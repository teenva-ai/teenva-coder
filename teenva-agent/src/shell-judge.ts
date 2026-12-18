import path from 'node:path';
import { judgeCommandAst } from './shell-ast.ts';

/**
 * Adapter between the workspace guard and the shell-AST interpreter in `shell-ast.ts`.
 * The interpreter parses the command (`shell-parse.ts`), tracks cwd and variables the command sets,
 * and judges every write-capable command. Scripts the model wrote earlier and then runs are judged
 * separately by `script-ledger.ts`.
 */
export interface JudgePolicy {
	roots: readonly string[];
	home: string;
	tmp: string;
	user: string;
	/** True when a write to this absolute path is allowed. */
	allows(absolute: string): boolean;
	/** Text of a script file the command runs, when known. Not used by the AST pass. */
	scriptTexts?(absolute: string): string[];
	/** The text heuristics, used when a nested string does not parse. */
	fallback(text: string, cwd: string): string | undefined;
}

export interface JudgeResult {
	reason?: string;
	/** Script files this command writes, by absolute path. The AST pass does not collect them. */
	written: Map<string, string>;
}

function under(root: string, target: string): boolean {
	const relative = path.relative(root, target);
	return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

export function judgeShellCommand(command: string, policy: JudgePolicy, startCwd: string): JudgeResult {
	const reason = judgeCommandAst(command, {
		roots: policy.roots,
		home: policy.home,
		tmpdir: policy.tmp,
		user: policy.user,
		allowed: policy.allows,
		inRoots: absolute => policy.roots.some(root => under(root, absolute)),
		legacy: policy.fallback,
	}, startCwd);
	return { reason, written: new Map() };
}
