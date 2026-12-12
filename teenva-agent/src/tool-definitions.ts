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
		description: 'Search workspace files. kind "lexical" is a literal search and is the default. kind "semantic" is used for a question only when the chunk index is trustworthy. If it is not, the tool searches lexically and says so. Results are capped. Prefer a specific query and glob over dumping a directory. Use this instead of grep or rg in the shell.',
		inputSchema: objectSchema({
			query: { type: 'string' },
			glob: { type: 'string' },
			path: { type: 'string' },
			kind: { type: 'string', enum: ['lexical', 'semantic'] },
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
		description: 'Delegate to a subagent that does not see this conversation. explore reads and searches only, for at most 8 turns. review returns a findings table. Pass a self-contained prompt. modelId must be on the allowlist. background true returns an id immediately so the run can be interrupted.',
		inputSchema: objectSchema({
			profile: { type: 'string', enum: ['explore', 'review'] },
			prompt: { type: 'string' },
			modelId: { type: 'string' },
			background: { type: 'boolean' },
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
		description: 'Review subagent only. Submit findings as severity, location (file:line), and finding. This ends the review.',
		inputSchema: objectSchema({
			findings: {
				type: 'array',
				items: objectSchema({
					severity: { type: 'string' },
					location: { type: 'string' },
					finding: { type: 'string' },
				}, ['severity', 'location', 'finding']),
			},
		}, ['findings']),
	},
];

export function definitionsNamed(names: readonly string[]): ToolDefinition[] {
	const wanted = new Set(names);
	return TOOL_DEFINITIONS.filter(tool => wanted.has(tool.name));
}
