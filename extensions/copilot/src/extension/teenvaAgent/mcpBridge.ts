/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import type { MessageImage, ToolDefinition } from '../../../../../teenva-agent/src/types.ts';

const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const START_WAIT_MS = 12_000;

interface McpToolInfo extends vscode.LanguageModelToolInformation {
	source?: { label?: string; name?: string };
}

/** Starts configured MCP servers when none of their tools are visible yet. */
export async function prepareMcpServers(token: vscode.CancellationToken): Promise<void> {
	if (token.isCancellationRequested || listedMcpTools().length > 0) {
		return;
	}
	const definitions = (vscode.lm as { mcpServerDefinitions?: readonly unknown[] }).mcpServerDefinitions;
	if (!definitions || definitions.length === 0) {
		return;
	}
	const pending = vscode.commands.executeCommand('workbench.mcp.startServer', '*', { waitForLiveTools: true });
	await Promise.race([
		pending.then(() => undefined, () => undefined),
		new Promise<void>(resolve => setTimeout(resolve, START_WAIT_MS)),
	]);
}

export function listedMcpTools(): ToolDefinition[] {
	const tools: ToolDefinition[] = [];
	for (const tool of vscode.lm.tools as readonly McpToolInfo[]) {
		if (!tool.tags?.includes('mcp') || !TOOL_NAME.test(tool.name)) {
			continue;
		}
		const server = tool.source?.label || tool.source?.name;
		const description = server ? `${tool.description}\nMCP server: ${server}` : tool.description;
		const schema = tool.inputSchema;
		tools.push({
			name: tool.name,
			description: (description || `MCP tool ${tool.name}`).slice(0, 2000),
			inputSchema: schema && typeof schema === 'object' ? schema as Record<string, unknown> : { type: 'object', properties: {} },
		});
	}
	return tools;
}

export async function callEditorMcpTool(
	name: string,
	input: unknown,
	toolInvocationToken: vscode.ChatRequest['toolInvocationToken'],
	token: vscode.CancellationToken,
): Promise<{ output: string; images?: MessageImage[] }> {
	const result = await vscode.lm.invokeTool(name, {
		input: input && typeof input === 'object' ? input as Record<string, unknown> : {},
		toolInvocationToken,
	}, token);
	const texts: string[] = [];
	const images: MessageImage[] = [];
	for (const part of result.content) {
		if (part instanceof vscode.LanguageModelTextPart) {
			texts.push(part.value);
			continue;
		}
		if (part instanceof vscode.LanguageModelDataPart) {
			if (part.mimeType.startsWith('image/')) {
				images.push({ mediaType: part.mimeType, base64: Buffer.from(part.data).toString('base64') });
			} else if (part.mimeType.startsWith('text/') || part.mimeType === 'application/json') {
				texts.push(Buffer.from(part.data).toString('utf8'));
			} else {
				texts.push(`[${part.mimeType}: ${part.data.byteLength} bytes]`);
			}
			continue;
		}
		if (part instanceof vscode.LanguageModelPromptTsxPart) {
			texts.push(typeof part.value === 'string' ? part.value : JSON.stringify(part.value));
		}
	}
	return { output: texts.join('\n'), ...(images.length > 0 ? { images } : {}) };
}
