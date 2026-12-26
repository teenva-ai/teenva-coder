import type { ToolDefinition } from './types.ts';

const objectSchema = (properties: Record<string, unknown>, required: string[]): Record<string, unknown> => ({
	type: 'object',
	properties,
	required,
	additionalProperties: false,
});

/**
 * Descriptions are behavior. A change here is a change to how the model acts,
 * and the snapshot test treats it that way.
 */
export const TOOL_DEFINITIONS: readonly ToolDefinition[] = [
	{
		name: 'search',
		description: 'Search workspace files. kind "lexical" is a literal search and is the default. kind "semantic" is used for a question only when the chunk index is trustworthy. If it is not, the tool searches lexically and says so. kind "files" finds files by name: the query is part of a name or path, or a glob such as *.log. Results are capped. Prefer a specific query and glob over dumping a directory. Use this instead of grep or rg in the shell.',
		inputSchema: objectSchema({
			query: { type: 'string' },
			glob: { type: 'string' },
			path: { type: 'string' },
			kind: { type: 'string', enum: ['lexical', 'semantic', 'files'] },
		}, ['query']),
	},
	{
		name: 'read_cached_output',
		description: 'Read the rest of a tool result that was cached. Use the id from the line that says "cached as". Pass offset to continue. Do not re-run the original tool just to see the truncated part.',
		inputSchema: objectSchema({
			id: { type: 'string' },
			offset: { type: 'integer' },
		}, ['id']),
	},
	{
		name: 'git_status',
		description: 'GitHub forge. Show the current branch and a short git status. Read-only. Output is capped. Use this instead of git status in the shell.',
		inputSchema: objectSchema({}, []),
	},
	{
		name: 'diff_stat',
		description: 'GitHub forge. Show git diff --stat for the working tree and the index. Pass path to limit the stat to one workspace file. Read-only. Output is capped. Use this instead of git diff in the shell.',
		inputSchema: objectSchema({
			path: { type: 'string' },
		}, []),
	},
	{
		name: 'create_pull_request',
		description: 'GitHub forge. Open a pull request with gh for the current branch. Requires approval. Does not push. The branch must already be on the remote. title and body are arguments, not shell text. Output is capped.',
		inputSchema: objectSchema({
			title: { type: 'string' },
			body: { type: 'string' },
			base: { type: 'string' },
		}, ['title', 'body']),
	},
	{
		name: 'failing_checks',
		description: 'GitHub forge. List failing checks on the current pull request. Passing checks are omitted. Read-only. Output is capped. Use this instead of gh pr checks in the shell.',
		inputSchema: objectSchema({}, []),
	},
	{
		name: 'ask_user',
		description: 'Ask the user a structured question when you are blocked on a choice only they can make. Provide at least two options. Do not invent their answer.',
		inputSchema: objectSchema({
			questions: {
				type: 'array',
				items: objectSchema({
					id: { type: 'string' },
					prompt: { type: 'string' },
					options: { type: 'array', items: { type: 'string' } },
				}, ['id', 'prompt', 'options']),
			},
		}, ['questions']),
	},
	{
		name: 'todo_write',
		description: 'Replace the session checklist. One item is in_progress at a time.',
		inputSchema: objectSchema({
			todos: {
				type: 'array',
				items: objectSchema({
					id: { type: 'string' },
					content: { type: 'string' },
					status: { type: 'string', enum: ['pending', 'in_progress', 'done'] },
				}, ['id', 'content', 'status']),
			},
		}, ['todos']),
	},
	{
		name: 'load_skill',
		description: 'Load a skill by name. Skills marked user-invoked return an error unless the user typed /name. Do not guess the body of a skill you have not loaded.',
		inputSchema: objectSchema({
			name: { type: 'string' },
		}, ['name']),
	},
	{
		name: 'best_practices',
		description: 'Look up the Teenva engineering rules (security, accessibility, API design, performance, testing, architecture, database, debugging and more), each with a stable id such as SEC-INJ-001. Call it BEFORE designing a module or choosing a pattern, before writing security-sensitive code, before building UI or an API, before optimising, before writing tests, before a refactor, or when an error or smell looks familiar. Describe the concern in "query", or pass a rule "id" to read one rule in full. Optionally narrow with "topics" and "phase", ask for "detail", and cap the count with "limit". Returns a few one-line rules (MUST or SHOULD, with severity) that you apply and cite by id. Read-only.',
		inputSchema: objectSchema({
			query: { type: 'string', description: 'The design question, pattern, risk or error you want guidance on, in a few words.' },
			id: { type: 'string', description: 'A rule id such as SEC-INJ-001. Returns that rule in full instead of searching.' },
			topics: { type: 'array', items: { type: 'string' }, description: 'Optional: only rules of these topics.' },
			topic: { type: 'string', description: 'Optional: one topic. Same as topics with a single entry.' },
			phase: { type: 'string', enum: ['plan', 'implement', 'review', 'debug', 'refactor'] },
			detail: { type: 'boolean', description: 'Optional: add the reasoning and a good and bad example of the top rule.' },
			limit: { type: 'integer', description: 'Optional: at most this many rules (default 4).' },
		}, []),
	},
	{
		name: 'finish',
		description: 'End the run when the task is done. files must be paths you wrote in this run or that already existed. Finish is refused while workspace diagnostics are dirty, and in debug mode while any file still contains TEENVA_DEBUG.',
		inputSchema: objectSchema({
			summary: { type: 'string' },
			files: { type: 'array', items: { type: 'string' } },
		}, ['summary']),
	},
	{
		name: 'present_plan',
		description: 'Plan mode only. Present the plan and stop. Do not edit in the same turn. Wait for the user to approve.',
		inputSchema: objectSchema({
			plan: { type: 'string' },
		}, ['plan']),
	},
	{
		name: 'task',
		description: 'Delegate to a subagent that does not see this conversation. explore reads and searches only, for at most 8 turns. review returns a findings table. security returns an OWASP-mapped findings table. ui-consistency compares spacing, colors and class patterns to sibling components and returns a findings table. edit implements a change in its own git worktree checkout and returns a summary, a patch, the changed files and an optional check result; it does not touch this workspace until apply_task_patch. Pass a self-contained prompt. modelId must be on the allowlist. background true returns an id immediately so the run can be interrupted (not for edit). check is a command for edit to run in its checkout.',
		inputSchema: objectSchema({
			profile: { type: 'string', enum: ['explore', 'review', 'security', 'ui-consistency', 'edit'] },
			prompt: { type: 'string' },
			modelId: { type: 'string' },
			background: { type: 'boolean' },
			check: { type: 'string' },
		}, ['profile', 'prompt']),
	},
	{
		name: 'resume_task',
		description: 'Continue a finished subagent by id. The child still does not see this conversation. Pass the id from the task result and a new prompt.',
		inputSchema: objectSchema({
			id: { type: 'string' },
			prompt: { type: 'string' },
		}, ['id', 'prompt']),
	},
	{
		name: 'interrupt_task',
		description: 'Stop a subagent before its next tool. The tool already running is left to finish. Pass the id from the task result.',
		inputSchema: objectSchema({
			id: { type: 'string' },
		}, ['id']),
	},
	{
		name: 'apply_task_patch',
		description: 'Write the result of an edit subagent into this workspace. Refuses, and writes nothing, if any file it changes was edited here since the checkout was made. Pass the id from the task result.',
		inputSchema: objectSchema({
			id: { type: 'string' },
		}, ['id']),
	},
	{
		name: 'best_of_n',
		description: 'Run 2 or 3 attempts of one prompt, each in its own worktree. The attempts do not edit this workspace. Use this when you want to compare approaches. Refuses when the host cannot create a worktree.',
		inputSchema: objectSchema({
			prompt: { type: 'string' },
			n: { type: 'integer' },
		}, ['prompt']),
	},
	{
		name: 'ocr_image',
		description: 'Extract text from one image with the server OCR library. This does not use the GPU vision model. Pass a workspace path to a png, jpg, gif, or webp file.',
		inputSchema: objectSchema({
			path: { type: 'string' },
		}, ['path']),
	},
	{
		name: 'fetch_url',
		description: 'Fetch the text of one public http or https page through the Teenva API. Use this for documentation and issues. Do not use the shell to curl a page.',
		inputSchema: objectSchema({
			url: { type: 'string' },
		}, ['url']),
	},
	{
		name: 'web_search',
		description: 'Search the public web through the Teenva API. Returns titles, links, and snippets. Use fetch_url to read one result.',
		inputSchema: objectSchema({
			query: { type: 'string' },
			count: { type: 'integer' },
		}, ['query']),
	},
	{
		name: 'transcribe_audio',
		description: 'Transcribe one workspace audio file on the server CPU. Returns text. Does not put the audio bytes into the conversation.',
		inputSchema: objectSchema({
			path: { type: 'string' },
		}, ['path']),
	},
	{
		name: 'speak',
		description: 'Synthesize speech on the server CPU and write the audio under .teenva/audio/. Returns the file path. Does not put the audio bytes into the conversation.',
		inputSchema: objectSchema({
			text: { type: 'string' },
		}, ['text']),
	},
	{
		name: 'remember',
		description: 'Append one durable fact to .teenva/memories.md. A fact is something still true next week, such as a port or a build flag. Do not store a todo list or the current task. The write is shown in the transcript so the user can delete it. The file caps at 200 lines.',
		inputSchema: objectSchema({
			fact: { type: 'string' },
		}, ['fact']),
	},
	{
		name: 'submit_review',
		description: 'Review and security subagents only. Submit findings as severity, location (file:line), and finding. Security findings also carry the checklist id, cwe, owasp and fix. Pass an empty findings list when there is nothing to report. This ends the review.',
		inputSchema: objectSchema({
			findings: {
				type: 'array',
				items: objectSchema({
					severity: { type: 'string' },
					location: { type: 'string' },
					finding: { type: 'string' },
					id: { type: 'string' },
					cwe: { type: 'string' },
					owasp: { type: 'string' },
					fix: { type: 'string' },
				}, ['severity', 'location', 'finding']),
			},
		}, ['findings']),
	},
	{
		name: 'run_tests',
		description: 'Run the project tests that cover your changes. With no input it maps the files changed in this run and in the working tree to related test files by name and by import graph, detects the runner (vitest, jest, mocha, node --test, pytest, unittest, go test, cargo test) and package manager from the manifests, and runs only those tests. files names source or test files to cover. pattern filters by test name. Returns pass and fail counts and the first failing assertions. It runs code, so it is not available in ask or plan mode. Use this instead of guessing a test command in the shell.',
		inputSchema: objectSchema({
			files: { type: 'array', items: { type: 'string' } },
			pattern: { type: 'string' },
			changed: { type: 'boolean' },
		}, []),
	},
	{
		name: 'commit_message',
		description: 'Read-only. Propose a Conventional Commits message (type, scope, imperative subject up to 72 characters, body bullets, BREAKING CHANGE footer when exported names were removed) from the staged or working-tree diff, or from diff text you pass. Pass summary to steer the subject. Pass message to validate one you wrote; the errors are specific. It never commits.',
		inputSchema: objectSchema({
			summary: { type: 'string' },
			diff: { type: 'string' },
			message: { type: 'string' },
		}, []),
	},
	{
		name: 'git_commit',
		description: 'Stage the named files and commit them with a Conventional Commits message. Requires approval and a valid message. files defaults to the files written in this run. Only those files are committed. Does not push and never skips hooks.',
		inputSchema: objectSchema({
			message: { type: 'string' },
			files: { type: 'array', items: { type: 'string' } },
		}, ['message']),
	},
	{
		name: 'find_components',
		description: 'Read-only. List the UI components in the workspace (React/Solid, Svelte, Vue, Angular) with their props and how many files import each, most imported first. Shared components (under components/ui, common, shared, primitives, atoms, or imported by 3 or more files) are marked. query filters by name, path or prop; dir limits to a directory such as components/ui. Call it before creating a new component, and reuse or extend what exists instead of adding a look-alike.',
		inputSchema: objectSchema({
			query: { type: 'string' },
			dir: { type: 'string' },
			limit: { type: 'integer' },
		}, []),
	},
	{
		name: 'ui_lint',
		description: 'Read-only. Check a stylesheet, component or snippet against the workspace design tokens. Reports raw hex or rgb colors, px or rem spacing and font sizes, arbitrary Tailwind values such as p-[13px] and inline style literals, names the token or class to use, and flags values off the spacing or type scale. Pass path (a workspace file) or text. kind is css, tailwind or jsx and is inferred from the extension. Run it on UI files you changed.',
		inputSchema: objectSchema({
			path: { type: 'string' },
			text: { type: 'string' },
			kind: { type: 'string', enum: ['css', 'tailwind', 'jsx'] },
		}, []),
	},
	{
		name: 'browser',
		description: 'Local headless browser (Playwright). Actions: open/navigate (http(s) or a workspace file://), snapshot, click, type, screenshot (optional viewport width/height), a11y_audit (optional tags). Ask and plan modes may only open, navigate, snapshot, screenshot and a11y_audit. Offered only when the host has a browser. TEENVA_BROWSER=0 turns it off.',
		inputSchema: objectSchema({
			action: { type: 'string', enum: ['open', 'navigate', 'snapshot', 'click', 'type', 'screenshot', 'a11y_audit'] },
			url: { type: 'string' },
			selector: { type: 'string' },
			text: { type: 'string' },
			viewport: {
				type: 'object',
				properties: { width: { type: 'integer' }, height: { type: 'integer' } },
				required: ['width', 'height'],
				additionalProperties: false,
			},
			tags: { type: 'array', items: { type: 'string' } },
		}, ['action']),
	},
];

/** Tools with an env switch. Off tools are neither offered to the model nor run. */
const TOOL_SWITCHES: Record<string, { env: string; defaultOn: boolean }> = {
	run_tests: { env: 'TEENVA_RUN_TESTS', defaultOn: true },
	commit_message: { env: 'TEENVA_COMMIT_MESSAGE', defaultOn: true },
	git_commit: { env: 'TEENVA_GIT_COMMIT', defaultOn: false },
	find_components: { env: 'TEENVA_FIND_COMPONENTS', defaultOn: true },
	ui_lint: { env: 'TEENVA_UI_LINT', defaultOn: true },
	browser: { env: 'TEENVA_BROWSER', defaultOn: true },
};

export function toolSwitchOn(name: string, env: Record<string, string | undefined> = process.env): boolean {
	const entry = TOOL_SWITCHES[name];
	if (!entry) {
		return true;
	}
	const value = (env[entry.env] ?? '').trim();
	if (value === '') {
		return entry.defaultOn;
	}
	return !/^(0|off|false|no)$/i.test(value);
}

export function definitionsNamed(names: readonly string[]): ToolDefinition[] {
	const wanted = new Set(names);
	return TOOL_DEFINITIONS.filter(tool => wanted.has(tool.name) && toolSwitchOn(tool.name));
}
