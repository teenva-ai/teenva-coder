/** Short prompt and the 8 read-only tools for a research subagent. */

export const RESEARCH_TOOLS = [
	'read_file',
	'grep_search',
	'file_search',
	'list_dir',
	'explore_code',
	'find_references',
	'repo_intel',
	'remember_task',
] as const;

const RESEARCH_SET = new Set<string>(RESEARCH_TOOLS);

export const RESEARCH_PROMPT = `# Research subagent

Answer the question from the code. Use only the tools you have. Do not edit files or run commands.
Cite a path for each finding. Then say what you did not check. Keep the answer short.`;

export function isResearchTool(name: string): boolean {
	const bare = name.trim().split(/[./]/).pop() ?? name;
	return RESEARCH_SET.has(bare);
}

export function researchToolsOnly<T extends { name: string }>(tools: readonly T[]): T[] {
	return tools.filter(tool => isResearchTool(tool.name));
}

/** The short description sent for the largest tools. Other tools keep theirs. */
const SHORT_DESCRIPTIONS: Record<string, string> = {
	run_in_terminal: 'Run one shell command in the workspace, wait for it to finish, and read the output. Do not edit files with terminal commands unless the user asks.',
	get_terminal_output: 'Read the latest output of a terminal that is still running.',
	apply_patch: 'Apply a patch to a file. Use it when a smaller edit tool cannot make the change.',
	task_complete: 'Call this when the requested work is done and the checks have passed.',
};

export function shortenToolDescription(name: string, description: string): string {
	const bare = name.trim().split(/[./]/).pop() ?? name;
	return SHORT_DESCRIPTIONS[bare] ?? description;
}

export function withShortToolDescriptions<T extends { name: string; description: string }>(tools: readonly T[]): T[] {
	return tools.map(tool => {
		const description = shortenToolDescription(tool.name, tool.description);
		return description === tool.description ? tool : { ...tool, description };
	});
}
