import type { ToolDefinition } from '../types.ts';

const objectSchema = (properties: Record<string, unknown>, required: string[]): Record<string, unknown> => ({
	type: 'object',
	properties,
	required,
	additionalProperties: false,
});

/**
 * File and shell tools the headless harness exposes. The editor uses Copilot's own
 * tools, so these are not part of TOOL_DEFINITIONS or the prompt snapshot.
 */
export const HARNESS_TOOL_DEFINITIONS: readonly ToolDefinition[] = [
	{
		name: 'read_files',
		description: 'Read up to 10 workspace text files with optional startLine/endLine (400-line cap per file).',
		inputSchema: objectSchema({
			files: {
				type: 'array',
				items: objectSchema({
					path: { type: 'string' },
					startLine: { type: 'integer' },
					endLine: { type: 'integer' },
				}, ['path']),
			},
		}, ['files']),
	},
	{
		name: 'edit',
		description: 'Exact string replace in one workspace file. Fails if old matches zero or many times. Pass old="" with new to create a missing file.',
		inputSchema: objectSchema({
			path: { type: 'string' },
			old: { type: 'string' },
			new: { type: 'string' },
			content: { type: 'string' },
			replacements: {
				type: 'array',
				items: objectSchema({ old: { type: 'string' }, new: { type: 'string' } }, ['old', 'new']),
			},
		}, ['path']),
	},
	{
		name: 'delete_file',
		description: 'Delete one workspace file. Always requires approval.',
		inputSchema: objectSchema({ path: { type: 'string' } }, ['path']),
	},
	{
		name: 'run_terminal',
		description: 'Run one command in the user\'s shell on their platform (see the terminal platform note). Not available in ask or plan mode. Non-allowlisted commands require approval.',
		inputSchema: objectSchema({
			command: { type: 'string' },
			cwd: { type: 'string' },
			timeout_ms: { type: 'integer' },
			mode: { type: 'string', enum: ['sync', 'async'] },
		}, ['command']),
	},
];

export const HARNESS_TOOL_NAMES: ReadonlySet<string> = new Set(HARNESS_TOOL_DEFINITIONS.map(tool => tool.name));

/** Tools a mode may use. ask/plan are read-only; run_terminal reports its own plan guard. */
export function harnessToolsForMode(mode: string): ToolDefinition[] {
	const readOnly = new Set(['read_files']);
	const all = new Set(HARNESS_TOOL_NAMES);
	const allowed = mode === 'ask' ? readOnly : mode === 'plan' ? new Set(['read_files', 'run_terminal']) : all;
	return HARNESS_TOOL_DEFINITIONS.filter(tool => allowed.has(tool.name));
}
