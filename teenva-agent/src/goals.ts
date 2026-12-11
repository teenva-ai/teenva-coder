import type { Goal, GoalCheck } from './types.ts';

/**
 * `/goal` arms a checklist only when the prompt names at least one file check.
 *
 * ```
 * /goal Add a ping route
 * check: src/ping.ts contains pong
 * ```
 */
export function goalFromPrompt(prompt: string): Goal | undefined {
	if (!prompt.startsWith('/goal')) {
		return undefined;
	}
	const lines = prompt.slice('/goal'.length).trim().split(/\r?\n/);
	const objective = (lines[0] ?? '').replace(/^objective:\s*/i, '').trim();
	if (!objective) {
		return undefined;
	}
	const checks: GoalCheck[] = [];
	for (const line of lines.slice(1)) {
		const match = /^\s*(?:- )?check:\s+(\S+)(?:\s+contains\s+(.+))?\s*$/i.exec(line);
		if (!match?.[1]) {
			continue;
		}
		const filePath = match[1];
		const contains = match[2]?.trim();
		checks.push({
			id: `check-${checks.length + 1}`,
			requirement: contains ? `${filePath} contains ${contains}` : `${filePath} exists`,
			path: filePath,
			contains: contains && contains.length > 0 ? contains : undefined,
		});
	}
	if (checks.length === 0) {
		return undefined;
	}
	return { objective, checks };
}

export function goalPrompt(goal: Goal): string {
	const lines = goal.checks.map(check => {
		const evidence = check.contains ? `${check.path} contains ${JSON.stringify(check.contains)}` : `${check.path} exists`;
		return `- ${check.id}: ${check.requirement} (${evidence})`;
	});
	return `# Goal\n\n${goal.objective}\n\nThis goal stays active until every check matches the workspace. finish is refused while any check fails.\n\n${lines.join('\n')}`;
}
