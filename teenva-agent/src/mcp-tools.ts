import type { ToolDefinition } from './types.ts';

/** OpenAI function names, and the editor's MCP tool ids, stay inside this shape. */
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;

export function mergeMcpTools(
	builtin: readonly ToolDefinition[],
	extra: readonly ToolDefinition[],
): { tools: ToolDefinition[]; mcpNames: Set<string> } {
	const names = new Set(builtin.map(tool => tool.name));
	const mcpNames = new Set<string>();
	const tools = [...builtin];
	for (const tool of extra) {
		if (!TOOL_NAME.test(tool.name) || names.has(tool.name)) {
			continue;
		}
		names.add(tool.name);
		mcpNames.add(tool.name);
		const schema = tool.inputSchema;
		tools.push({
			name: tool.name,
			description: tool.description?.trim() || `MCP tool ${tool.name}`,
			inputSchema: schema && typeof schema === 'object' ? schema : { type: 'object', properties: {} },
		});
	}
	return { tools, mcpNames };
}
