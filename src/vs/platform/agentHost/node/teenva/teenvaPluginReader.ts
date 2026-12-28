/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Teenva AI. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { basename, isEqualOrParent, normalizePath, relativePath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { type MarkdownNode, parseFrontMatter } from '../../../../base/common/yaml.js';
import { localize } from '../../../../nls.js';
import { type IParsedPlugin, parsePlugin } from '../../../agentPlugins/common/pluginParsers.js';
import { FileOperationResult, type IFileService, toFileOperationResult } from '../../../files/common/files.js';
import type { ToolDefinition } from '../../common/state/protocol/state.js';
import type { ChildCustomization } from '../../common/state/sessionState.js';
import { toChildCustomizations } from '../shared/pluginConverters.js';
import type { ITeenvaSkill } from './teenvaRuntime.js';

const MAX_FILE_SIZE = 200 * 1024;
/** Per kind (skills, agents, rules) and plugin. */
const MAX_FILES = 200;
const MAX_SKILL_BODY = 24_000;
/** The window cuts the server part of `mcp_server_tool` to this length. */
const MAX_SERVER_NAME = 13;

export interface ITeenvaPluginSkill extends ITeenvaSkill {
	/** False when the file says that the user cannot call it with `/name`. */
	readonly userCanCall: boolean;
}

export interface ITeenvaPluginAgent {
	readonly uri: URI;
	readonly name: string;
	readonly instructions: string;
	/** The names as written in the file. */
	readonly tools: readonly string[] | undefined;
}

export interface ITeenvaPluginRule {
	/** Path inside the plugin. */
	readonly source: string;
	readonly body: string;
	/** Absent when the rule always applies. */
	readonly globs: readonly string[] | undefined;
}

/** The parts of one plugin that our agent can use, read into memory. */
export interface ITeenvaPlugin {
	readonly dir: URI;
	/** What the window shows. Hooks and MCP servers are left out, because they do not run. */
	readonly children: readonly ChildCustomization[];
	readonly skills: readonly ITeenvaPluginSkill[];
	readonly agents: readonly ITeenvaPluginAgent[];
	readonly rules: readonly ITeenvaPluginRule[];
	/** Files that were left out, one line for each. */
	readonly problems: readonly string[];
	readonly hasHooksOrServers: boolean;
}

interface IFile {
	readonly header: MarkdownNode | undefined;
	readonly body: string;
}

/** Reads a plugin that was copied to the host. Files that lead out of its folder or are too large are left out. */
export async function readTeenvaPlugin(dir: URI, fileService: IFileService, userHome: URI): Promise<ITeenvaPlugin> {
	const parsed = await parsePlugin(dir, fileService, undefined, userHome, dir, { deduplicateAgentsByName: false });
	const root = await realPath(dir, fileService);
	const problems: string[] = [];
	const usable = new Set<string>();

	const readAll = async <T extends { readonly uri: URI }, R>(items: readonly T[], map: (item: T, file: IFile, path: string) => R): Promise<R[]> => {
		if (items.length > MAX_FILES) {
			problems.push(localize('teenva.tooManyFiles', "Only the first {0} of {1} files are used in {2}.", MAX_FILES, items.length, basename(dir)));
		}
		const results: R[] = [];
		// The parser gives them in the order the disk answers. A fixed order keeps the prompt the same.
		for (const item of [...items].sort((a, b) => a.uri.path < b.uri.path ? -1 : 1).slice(0, MAX_FILES)) {
			const path = relativePath(dir, item.uri) ?? basename(item.uri);
			try {
				const file = await readFile(item.uri, root, fileService);
				results.push(map(item, file, path));
				usable.add(item.uri.toString());
			} catch (error) {
				problems.push(toFileOperationResult(error as Error) === FileOperationResult.FILE_TOO_LARGE
					? localize('teenva.fileTooLarge', "{0} is larger than {1} KB and is not used.", path, MAX_FILE_SIZE / 1024)
					: localize('teenva.fileUnreadable', "{0} cannot be used: {1}", path, error instanceof Error ? error.message : String(error)));
			}
		}
		return results;
	};

	const skills = await readAll<IParsedPlugin['skills'][number], ITeenvaPluginSkill>(parsed.skills, (skill, file) => ({
		name: skill.name,
		description: skill.description ?? '',
		body: cut(file.body, MAX_SKILL_BODY),
		source: skill.uri.fsPath,
		...(skill.disableModelInvocation ? { userInvokedOnly: true } : {}),
		userCanCall: !skill.disableUserInvocation,
	}));
	// A prompt file is text that the user calls with `/name`, so it works like a skill that only the user can call.
	const prompts = await readAll<{ uri: URI; name: string }, ITeenvaPluginSkill>((parsed.prompts ?? []).map(prompt => ({ uri: URI.parse(prompt.uri), name: prompt.name })), (prompt, file) => ({
		name: prompt.name,
		description: file.header?.getStringValue('description') ?? '',
		body: cut(file.body, MAX_SKILL_BODY),
		source: prompt.uri.fsPath,
		userInvokedOnly: true,
		userCanCall: true,
	}));
	const agents = await readAll<IParsedPlugin['agents'][number], ITeenvaPluginAgent>(parsed.agents, (agent, file) => ({
		uri: agent.uri,
		name: agent.name,
		instructions: file.body,
		tools: agent.tools,
	}));
	const rules: ITeenvaPluginRule[] = [];
	const optionalRules: ITeenvaPluginSkill[] = [];
	await readAll(parsed.instructions, (rule, file, source) => {
		if (!file.body) {
			return;
		}
		const globs = readGlobs(file.header) ?? rule.globs?.filter(Boolean) ?? [];
		if (rule.alwaysApply || globs.some(glob => /^(\*\*\/?)?\*{1,2}$/.test(glob))) {
			rules.push({ source, body: file.body, globs: undefined });
		} else if (globs.length) {
			rules.push({ source, body: file.body, globs: globs.flatMap(expandBraces) });
		} else if (rule.alwaysApply === false) {
			// "Use it when it fits": the agent sees the description and loads the text itself.
			optionalRules.push({ name: rule.name, description: rule.description ?? '', body: cut(file.body, MAX_SKILL_BODY), source: rule.uri.fsPath, userCanCall: false });
		} else {
			rules.push({ source, body: file.body, globs: undefined });
		}
	});

	return {
		dir,
		children: toChildCustomizations([{ ...parsed, hooks: [], mcpServers: [] }]).filter(child => usable.has(child.uri)),
		skills: [...skills, ...prompts, ...optionalRules],
		agents,
		rules,
		problems,
		hasHooksOrServers: parsed.hooks.length > 0 || parsed.mcpServers.length > 0,
	};
}

async function realPath(resource: URI, fileService: IFileService): Promise<URI> {
	return normalizePath(await fileService.realpath(resource) ?? resource);
}

/** `root` has its links resolved already. */
async function readFile(resource: URI, root: URI, fileService: IFileService): Promise<IFile> {
	const real = await realPath(resource, fileService);
	if (!isEqualOrParent(real, root)) {
		throw new Error(localize('teenva.outsidePlugin', "it is outside of the plugin folder"));
	}
	const text = (await fileService.readFile(real, { limits: { size: MAX_FILE_SIZE } })).value.toString();
	const header = parseFrontMatter(text);
	return { header, body: (header?.body ?? text).trim() };
}

export function cut(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max)}\n[cut at ${max} characters]` : text;
}

/** Reads the patterns from the text itself, because a plain list parser splits `{ts,tsx}` at the comma. */
function readGlobs(header: MarkdownNode | undefined): string[] | undefined {
	for (const key of ['globs', 'applyTo', 'paths']) {
		const value = header?.getStringValue(key);
		if (value !== undefined) {
			return splitOutsideBraces(value).map(glob => glob.trim().replace(/^(['"])(.*)\1$/, '$2')).filter(Boolean);
		}
	}
	return undefined;
}

function splitOutsideBraces(text: string): string[] {
	const parts = [''];
	let depth = 0;
	for (const char of text) {
		depth += char === '{' ? 1 : char === '}' ? -1 : 0;
		if (char === ',' && depth <= 0) {
			parts.push('');
		} else {
			parts[parts.length - 1] += char;
		}
	}
	return parts;
}

/** The loop does not know `{a,b}`, so it gets one pattern for each choice. */
export function expandBraces(glob: string): string[] {
	const match = /^(.*?)\{([^{}]*)\}(.*)$/.exec(glob);
	if (!match) {
		return [glob];
	}
	return match[2].split(',').slice(0, 20).flatMap(choice => expandBraces(`${match[1]}${choice.trim()}${match[3]}`)).slice(0, 100);
}

// #region Tools of a custom agent

const READ = ['search', 'read_files', 'best_practices', 'git_status', 'diff_stat', 'failing_checks', 'find_components', 'ui_lint', 'commit_message', 'ocr_image', 'transcribe_audio', 'problems', 'usages'];
const EDIT = ['edit', 'delete_file'];
const EXECUTE = ['run_terminal', 'run_tests', 'git_commit', 'create_pull_request', 'runTests', 'testFailure'];
const WEB = ['web_search', 'fetch_url'];
const AGENT = ['task', 'resume_task', 'interrupt_task', 'apply_task_patch', 'best_of_n'];
const BROWSER = ['browser', 'openBrowserPage', 'readPage', 'screenshotPage', 'navigatePage', 'clickElement', 'typeInPage', 'hoverElement', 'dragElement', 'handleDialog', 'runPlaywrightCode', 'list_browser_pages'];

/** Groups of tools. `group/tool` names one tool of a group. */
const TOOL_GROUPS: Readonly<Record<string, readonly string[]>> = {
	read: READ,
	search: READ,
	edit: EDIT,
	execute: EXECUTE,
	web: WEB,
	agent: AGENT,
	todo: ['todo_write'],
	vscode: ['ask_user'],
	browser: BROWSER,
};

/** Names as people write them in agent files, in lower case and without `_` and `-`. */
const TOOL_NAMES = new Map<string, readonly string[]>([
	...Object.entries(TOOL_GROUPS),
	...[...READ, ...EDIT, ...EXECUTE, ...WEB, ...BROWSER, 'todo_write', 'ask_user', 'load_skill', 'speak', 'remember'].filter(name => !Object.hasOwn(TOOL_GROUPS, name)).map((name): [string, string[]] => [toKey(name), [name]]),
	...['readfile', 'view', 'readnotebook', 'notebookread', 'viewimage'].map((name): [string, string[]] => [name, ['read_files']]),
	...['codebase', 'filesearch', 'textsearch', 'listdirectory', 'searchresults', 'grep', 'glob', 'rg', 'ls'].map((name): [string, string[]] => [name, ['search']]),
	['changes', ['git_status', 'diff_stat']],
	...['write', 'multiedit', 'notebookedit', 'editfiles', 'editnotebook', 'createfile', 'createdirectory', 'create', 'applypatch', 'strreplace'].map((name): [string, string[]] => [name, EDIT]),
	...['bash', 'powershell', 'shell', 'terminal', 'runinterminal', 'runcommands', 'runtask', 'runtasks'].map((name): [string, string[]] => [name, ['run_terminal']]),
	['fetch', ['fetch_url']],
	['webfetch', ['fetch_url']],
	...['task', 'agents', 'subagent', 'runsubagent'].map((name): [string, string[]] => [name, AGENT]),
	...['todos', 'todolist', 'managetodolist'].map((name): [string, string[]] => [name, ['todo_write']]),
	...['askquestions', 'askuserquestion'].map((name): [string, string[]] => [name, ['ask_user']]),
	['skill', ['load_skill']],
	['memory', ['remember']],
]);

function toKey(name: string): string {
	return name.toLowerCase().replace(/[_\-\s]/g, '');
}

/**
 * Maps the tool list of an agent file to the tools of our loop and the tools the windows offer.
 * No list means no limit. `known` is false when no name of the list says anything to us. Then only reading is allowed.
 */
export function toLoopTools(names: readonly string[] | undefined, windowTools: readonly Pick<ToolDefinition, 'name'>[]): { readonly tools: readonly string[] | undefined; readonly known: boolean } {
	if (!names?.length) {
		return { tools: undefined, known: true };
	}
	const tools = new Set<string>();
	for (const written of names) {
		// `Bash(git:*)` names the tool before the bracket. Each command still needs its approval.
		const name = written.trim().replace(/^#/, '').replace(/\(.*\)$/, '').replace(/^mcp__(.+?)__/, '$1/');
		if (name === '*') {
			return { tools: undefined, known: true };
		}
		const slash = name.lastIndexOf('/');
		const group = slash > 0 ? name.slice(0, slash) : undefined;
		const tool = name.slice(slash + 1);
		if (group === undefined || Object.hasOwn(TOOL_GROUPS, group.toLowerCase())) {
			const found = tool === '*' && group ? TOOL_GROUPS[group.toLowerCase()] : TOOL_NAMES.get(toKey(tool));
			found?.forEach(item => tools.add(item));
		}
		for (const offered of windowTools) {
			if (matchesWindowTool(offered.name, group, tool)) {
				tools.add(offered.name);
			}
		}
	}
	return tools.size ? { tools: [...tools], known: true } : { tools: READ, known: false };
}

/** MCP tools of the window are called `mcp_server_tool`. An agent file names them `server/tool` or `server/*`. */
function matchesWindowTool(offered: string, group: string | undefined, tool: string): boolean {
	if (group === undefined) {
		return toKey(offered) === toKey(tool);
	}
	const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
	const name = plain(offered);
	const server = plain(group.slice(group.lastIndexOf('/') + 1).slice(0, MAX_SERVER_NAME));
	const prefix = [`mcp_${server}_`, `${server}_`].find(start => name.startsWith(start));
	return !!server && prefix !== undefined && (tool === '*' || name.slice(prefix.length) === plain(tool));
}

// #endregion
