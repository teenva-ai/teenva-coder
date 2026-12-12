/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AsyncLocalStorage } from 'node:async_hooks';
import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { BasePromptElementProps, PromptElement, TextChunk, type PromptPiece } from '@vscode/prompt-tsx';
import { CancellationToken, LanguageModelTextPart, LanguageModelToolInvocationOptions, LanguageModelToolInvocationPrepareOptions, LanguageModelToolResult, PreparedToolInvocation } from 'vscode';
import { ToolName } from '../tools/common/toolNames';
import { ICopilotTool, ToolRegistry } from '../tools/common/toolsRegistry';
import { IToolsService } from '../tools/common/toolsService';
import { textResult, toolOff, workspaceRoot } from './extraTools/support';
import { useCopilotAgentLoop } from './copilotLoopSetting';

/** Child system prompts are capped so one agent file cannot fill the parent context. */
export const CUSTOM_AGENT_BODY_CAP = 8_000;

/** One-line descriptions in the parent catalog. The body is not included. */
const CATALOG_DESCRIPTION_CAP = 500;

/** Read at most this many bytes. The body is then capped at {@link CUSTOM_AGENT_BODY_CAP}. */
const AGENT_FILE_READ_CAP = 64 * 1024;

export const TEENVA_AGENT_TOOL_NAME = 'teenva_agent';

const CHILD_AGENT_HEADER = 'Teenva-Agent: ';

const delegatedAgentName = new AsyncLocalStorage<string>();
const invocationAgentNames = new Map<string, string>();

export interface CustomAgent {
	readonly name: string;
	readonly description: string;
	/** Markdown body after front matter, capped at {@link CUSTOM_AGENT_BODY_CAP}. */
	readonly body: string;
	readonly source: 'project' | 'user';
}

export interface TeenvaCustomAgentPromptProps extends BasePromptElementProps {
	/** Catalog for the parent, or the child system prompt. Empty when the Copilot loop flag is off. */
	readonly text: string;
}

/**
 * Name and description catalog, or the delegated child's system prompt.
 * Rendered only when {@link useCopilotAgentLoop} is on.
 */
export class TeenvaCustomAgentPrompt extends PromptElement<TeenvaCustomAgentPromptProps> {
	override render(): PromptPiece | undefined {
		if (!useCopilotAgentLoop()) {
			return undefined;
		}
		const text = this.props.text.trim();
		if (text.length === 0) {
			return undefined;
		}
		return { ctor: TextChunk, props: {}, children: [text] };
	}
}

/**
 * Project agents are `<workspace>/.teenva/agents/*.md`.
 * User agents are `~/.teenva/agents/*.md`.
 * Files without a `name` are ignored. On a name collision the project file wins.
 */
export async function loadCustomAgents(workspaceRootPath?: string): Promise<CustomAgent[]> {
	const userDir = userAgentsDirectory();
	const projectDir = workspaceRootPath ? path.join(workspaceRootPath, '.teenva', 'agents') : undefined;
	const [userAgents, projectAgents] = await Promise.all([
		userDir ? readAgentsIn(userDir, 'user') : Promise.resolve([]),
		projectDir ? readAgentsIn(projectDir, 'project') : Promise.resolve([]),
	]);
	const byName = new Map<string, CustomAgent>();
	for (const agent of userAgents) {
		byName.set(agent.name, agent);
	}
	for (const agent of projectAgents) {
		byName.set(agent.name, agent);
	}
	return [...byName.values()];
}

/** Parent-facing list. Empty when there are no named agents. */
export function formatCustomAgentCatalog(agents: readonly CustomAgent[]): string {
	if (agents.length === 0) {
		return '';
	}
	const lines = [...agents]
		.sort((a, b) => a.name.localeCompare(b.name))
		.map(agent => {
			const description = agent.description.replace(/\s+/g, ' ').trim().slice(0, CATALOG_DESCRIPTION_CAP);
			return description ? `- ${agent.name}: ${description}` : `- ${agent.name}`;
		});
	return [
		'# Custom agents',
		'',
		'Project agents are .teenva/agents/*.md. User agents are ~/.teenva/agents/*.md. When the name is the same, the project file wins. Choose an agent from its description. Delegate with teenva_agent: pass the name and a self-contained prompt. The child does not see this conversation. The file body is the child\'s system prompt. explore_subagent, search_subagent, and execution_subagent stay available.',
		'',
		...lines,
	].join('\n');
}

/** System prompt applied to the child when the parent delegates to this agent. */
export function formatCustomAgentSystemPrompt(agent: CustomAgent): string {
	const header = [
		`# Agent: ${agent.name}`,
		'',
		`You are the "${agent.name}" agent. The instructions below are your system prompt. They take precedence over the instructions above.`,
	].join('\n');
	const body = agent.body.trim();
	return body ? `${header}\n\n${body}` : header;
}

export function customAgentChildPrompt(name: string, task: string): string {
	return `${CHILD_AGENT_HEADER}${name}\n\n${task}`;
}

/**
 * The child is a Copilot subagent whose first message names the agent, or the
 * in-flight `teenva_agent` call. The parent prompt has no subagent invocation id.
 */
export function resolveDelegatedCustomAgent(agents: readonly CustomAgent[], input: {
	readonly subAgentInvocationId?: string;
	readonly firstMessage?: string;
	readonly query?: string;
}): CustomAgent | undefined {
	const invocationId = input.subAgentInvocationId;
	if (!invocationId) {
		return undefined;
	}
	const name = customAgentNameFromMessage(input.firstMessage)
		?? customAgentNameFromMessage(input.query)
		?? delegatedAgentName.getStore()
		?? invocationAgentNames.get(invocationId);
	if (!name) {
		return undefined;
	}
	const agent = agents.find(candidate => candidate.name === name);
	if (!agent) {
		return undefined;
	}
	invocationAgentNames.set(invocationId, agent.name);
	if (invocationAgentNames.size > 32) {
		const oldest = invocationAgentNames.keys().next().value;
		if (oldest) {
			invocationAgentNames.delete(oldest);
		}
	}
	return agent;
}

export function customAgentPromptForContext(agents: readonly CustomAgent[], context: {
	readonly request?: { readonly subAgentInvocationId?: string };
	readonly tools?: { readonly subAgentInvocationId?: string };
	readonly query: string;
	readonly conversation?: { readonly turns: readonly { readonly request: { readonly message: string } }[] };
}): string {
	const delegated = resolveDelegatedCustomAgent(agents, {
		subAgentInvocationId: context.tools?.subAgentInvocationId ?? context.request?.subAgentInvocationId,
		firstMessage: context.conversation?.turns[0]?.request.message,
		query: context.query,
	});
	return delegated ? formatCustomAgentSystemPrompt(delegated) : formatCustomAgentCatalog(agents);
}

export function parseCustomAgentMarkdown(content: string, source: CustomAgent['source']): CustomAgent | undefined {
	const split = splitFrontMatter(content);
	const name = split.data.name?.trim();
	if (!name) {
		return undefined;
	}
	return {
		name,
		description: split.data.description?.trim() ?? '',
		body: split.body.trim().slice(0, CUSTOM_AGENT_BODY_CAP),
		source,
	};
}

function customAgentNameFromMessage(message: string | undefined): string | undefined {
	if (!message) {
		return undefined;
	}
	const match = /(?:^|\n)Teenva-Agent: ([^\n\r]+)/.exec(message.slice(0, 800));
	const name = match?.[1]?.trim();
	return name ? name : undefined;
}

function userAgentsDirectory(): string | undefined {
	try {
		const home = homedir();
		return home ? path.join(home, '.teenva', 'agents') : undefined;
	} catch {
		return undefined;
	}
}

async function readAgentsIn(dir: string, source: CustomAgent['source']): Promise<CustomAgent[]> {
	let names: string[];
	try {
		const entries = await readdir(dir, { withFileTypes: true });
		names = entries
			.filter(entry => entry.isFile() || entry.isSymbolicLink())
			.map(entry => entry.name)
			.filter(name => name.toLowerCase().endsWith('.md'))
			.sort((a, b) => a.localeCompare(b));
	} catch {
		return [];
	}
	const agents: CustomAgent[] = [];
	for (const fileName of names) {
		const agent = await readAgentFile(path.join(dir, fileName), source);
		if (agent) {
			agents.push(agent);
		}
	}
	return agents;
}

async function readAgentFile(filePath: string, source: CustomAgent['source']): Promise<CustomAgent | undefined> {
	try {
		const info = await stat(filePath);
		if (!info.isFile()) {
			return undefined;
		}
		return parseCustomAgentMarkdown(await readFileCapped(filePath), source);
	} catch {
		return undefined;
	}
}

async function readFileCapped(filePath: string): Promise<string> {
	const handle = await open(filePath, 'r');
	try {
		const buffer = Buffer.alloc(AGENT_FILE_READ_CAP);
		const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
		return buffer.subarray(0, bytesRead).toString('utf8');
	} finally {
		await handle.close();
	}
}

function splitFrontMatter(content: string): { data: Record<string, string>; body: string } {
	const text = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
	const firstBreak = text.indexOf('\n');
	const firstLine = (firstBreak === -1 ? text : text.slice(0, firstBreak)).trim();
	if (firstLine !== '---') {
		return { data: {}, body: text };
	}
	const rest = firstBreak === -1 ? '' : text.slice(firstBreak + 1);
	const close = rest.search(/\n---[ \t]*(\n|$)/);
	if (close === -1) {
		return { data: {}, body: text };
	}
	const raw = rest.slice(0, close);
	const after = rest.slice(close).replace(/^\n---[ \t]*\n?/, '');
	return { data: parseFrontMatter(raw), body: after.replace(/^\n/, '') };
}

function parseFrontMatter(raw: string): Record<string, string> {
	const data: Record<string, string> = {};
	for (const line of raw.split('\n')) {
		const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line.trim());
		if (!match) {
			continue;
		}
		const inline = match[2].trim();
		if (!inline || inline === '|' || inline === '>') {
			continue;
		}
		data[match[1]] = unquote(inline);
	}
	return data;
}

function unquote(value: string): string {
	if ((value.startsWith('"') && value.endsWith('"') && value.length >= 2) || (value.startsWith("'") && value.endsWith("'") && value.length >= 2)) {
		return value.slice(1, -1);
	}
	return value;
}

interface ITeenvaAgentParams {
	name?: string;
	prompt?: string;
}

/**
 * Delegates to the existing `runSubagent` loop. The markdown body is applied
 * as the child system prompt by {@link TeenvaCustomAgentPrompt}.
 */
class TeenvaAgentTool implements ICopilotTool<ITeenvaAgentParams> {
	public static readonly toolName: ToolName = TEENVA_AGENT_TOOL_NAME as ToolName;
	public static readonly nonDeferred = true;

	constructor(@IToolsService private readonly toolsService: IToolsService) { }

	prepareInvocation(options: LanguageModelToolInvocationPrepareOptions<ITeenvaAgentParams>, _token: CancellationToken): PreparedToolInvocation {
		const name = options.input.name?.trim();
		return { invocationMessage: name ? `Running ${name}` : 'Running custom agent' };
	}

	async invoke(options: LanguageModelToolInvocationOptions<ITeenvaAgentParams>, token: CancellationToken): Promise<LanguageModelToolResult> {
		const off = toolOff(TEENVA_AGENT_TOOL_NAME);
		if (off) {
			return off;
		}
		const name = String(options.input.name ?? '').trim();
		const task = String(options.input.prompt ?? '').trim();
		if (!name || !task) {
			return textResult(`${TEENVA_AGENT_TOOL_NAME} requires a name and a prompt`);
		}
		const agents = await loadCustomAgents(workspaceFromInvocation(options));
		const agent = agents.find(candidate => candidate.name === name);
		if (!agent) {
			const catalog = formatCustomAgentCatalog(agents);
			const available = catalog || 'No custom agents are loaded.';
			return textResult(`Unknown agent "${name}".\n\n${available}`);
		}
		try {
			const result = await delegatedAgentName.run(agent.name, () => this.toolsService.invokeTool(ToolName.CoreRunSubagent, {
				...options,
				input: {
					prompt: customAgentChildPrompt(agent.name, task),
					description: (agent.description || agent.name).slice(0, 200),
				},
			}, token));
			const text = toolResultText(result);
			return textResult(`Result from the "${agent.name}" agent:\n\n${text}`);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return textResult(`${TEENVA_AGENT_TOOL_NAME} failed: ${message}`);
		}
	}
}

function workspaceFromInvocation(options: { workingDirectory?: unknown }): string | undefined {
	const workingDirectory = options.workingDirectory;
	if (typeof workingDirectory === 'string' && workingDirectory.length > 0) {
		return workingDirectory;
	}
	if (workingDirectory && typeof workingDirectory === 'object' && 'fsPath' in workingDirectory) {
		const fsPath = (workingDirectory as { fsPath?: unknown }).fsPath;
		if (typeof fsPath === 'string' && fsPath.length > 0) {
			return fsPath;
		}
	}
	return workspaceRoot();
}

function toolResultText(result: { content: readonly unknown[] }): string {
	const parts: string[] = [];
	for (const part of result.content) {
		if (part instanceof LanguageModelTextPart && part.value.length > 0) {
			parts.push(part.value);
		}
	}
	const text = parts.join('').trim();
	return text || 'Agent completed with no output';
}

ToolRegistry.registerTool(TeenvaAgentTool);
