/**
 * Read-only repository-intelligence tools backed by the local code index: symbol outline, definitions and
 * references (index, or the language server when a position is given), import-graph impact, call graph, and the
 * project-level views (architecture, endpoints, database schema, dependencies, environment variables).
 * None writes, so all of them stay available in ask and plan mode.
 */
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import path from 'node:path';
import { CancellationToken, LanguageModelToolInvocationOptions, LanguageModelToolInvocationPrepareOptions, LanguageModelToolResult, PreparedToolInvocation } from 'vscode';
import * as vscode from 'vscode';
import {
	apiBaselineFor,
	capOutput,
	checkDocsSync,
	checkQuality,
	ensureApiBaseline,
	formatArchitecture,
	formatCallees,
	formatCallers,
	formatDefinitions,
	formatDocsSync,
	formatEndpoints,
	formatEnvUsage,
	formatOutline,
	formatPackages,
	formatQuality,
	formatReach,
	formatRefactorSignals,
	formatReferences,
	formatSchema,
	formatSqlite,
	introspectSqlite,
	localRefactorSignals,
	type CodeIndexStore,
} from '../../../../../../teenva-agent/src/index.ts';
import { resolveInWorkspace } from '../../../../../../teenva-agent/src/tools.ts';
import { ToolName } from '../../tools/common/toolNames';
import { ICopilotTool, ToolRegistry } from '../../tools/common/toolsRegistry';
import { describeDatabase } from '../databaseConnections';
import { ensureWorkspaceCodeIndex, workspaceArchitecture } from '../workspaceSearchIndex';
import { blockedChatMode, textResult, toolOff, workspaceRoot } from './support';

/** The index of the open folder, or a message to return when there is none. */
async function openIndex(toolName: string): Promise<{ root: string; index: CodeIndexStore } | LanguageModelToolResult> {
	const off = toolOff(toolName);
	if (off) {
		return off;
	}
	const root = workspaceRoot();
	if (!root) {
		return textResult(`Open a folder before using ${toolName}.`);
	}
	try {
		const index = await ensureWorkspaceCodeIndex(root);
		if (index.fileCount() === 0) {
			return textResult('The code index is empty (still building, or no source files). Use grep and read_file for now.');
		}
		return { root, index };
	} catch (error) {
		return textResult(`The code index is unavailable: ${error instanceof Error ? error.message : String(error)}`);
	}
}

function isResult(value: unknown): value is LanguageModelToolResult {
	return value instanceof LanguageModelToolResult;
}

/** A workspace-relative, forward-slash path, whether the model passed a relative or an absolute one. */
function relativePath(root: string, input: string | undefined): string {
	const text = (input ?? '').trim().replace(/\\/g, '/');
	if (!text) {
		return '';
	}
	if (path.isAbsolute(text)) {
		const relative = path.relative(root, text).split(path.sep).join('/');
		return relative.startsWith('..') ? text : relative;
	}
	return text.replace(/^\.\//, '');
}

interface IOutlineParams { path?: string }

class SymbolOutlineTool implements ICopilotTool<IOutlineParams> {
	public static readonly toolName: ToolName = 'get_symbol_outline' as ToolName;
	public static readonly nonDeferred = true;

	prepareInvocation(options: LanguageModelToolInvocationPrepareOptions<IOutlineParams>, _token: CancellationToken): PreparedToolInvocation {
		return { invocationMessage: `Reading the symbol outline of ${options.input.path ?? 'a file'}` };
	}

	async invoke(options: LanguageModelToolInvocationOptions<IOutlineParams>, _token: CancellationToken): Promise<LanguageModelToolResult> {
		const opened = await openIndex('get_symbol_outline');
		if (isResult(opened)) {
			return opened;
		}
		const file = relativePath(opened.root, options.input.path);
		if (!file) {
			return textResult('get_symbol_outline needs a workspace path.');
		}
		return textResult(formatOutline(file, opened.index.intel.outline(file)));
	}
}

interface ISymbolLookupParams { symbol?: string; path?: string; line?: number; column?: number }

type LspLocation = vscode.Location | vscode.LocationLink;

function locationOf(item: LspLocation): vscode.Location {
	return 'targetUri' in item ? new vscode.Location(item.targetUri, item.targetSelectionRange ?? item.targetRange) : item;
}

/** The symbol name under a position, for the index fallback and the report header. */
async function wordAt(uri: vscode.Uri, line: number, column: number | undefined, symbol: string | undefined): Promise<{ position: vscode.Position; word: string } | undefined> {
	const document = await vscode.workspace.openTextDocument(uri);
	const zeroLine = Math.max(0, Math.min(line - 1, document.lineCount - 1));
	let character = column !== undefined && column > 0 ? column - 1 : -1;
	if (character < 0 && symbol) {
		character = document.lineAt(zeroLine).text.indexOf(symbol);
	}
	if (character < 0) {
		character = document.lineAt(zeroLine).firstNonWhitespaceCharacterIndex;
	}
	const position = new vscode.Position(zeroLine, character);
	const range = document.getWordRangeAtPosition(position);
	return { position, word: range ? document.getText(range) : symbol ?? '' };
}

async function describeLocations(root: string, locations: readonly LspLocation[], limit: number): Promise<string[]> {
	const lines: string[] = [];
	for (const item of locations.slice(0, limit)) {
		const location = locationOf(item);
		const relative = path.relative(root, location.uri.fsPath).split(path.sep).join('/');
		let preview = '';
		try {
			const document = await vscode.workspace.openTextDocument(location.uri);
			preview = document.lineAt(location.range.start.line).text.trim().slice(0, 140);
		} catch {
			preview = '';
		}
		lines.push(`${relative.startsWith('..') ? location.uri.fsPath : relative}:${location.range.start.line + 1}:${location.range.start.character + 1}${preview ? `  ${preview}` : ''}`);
	}
	return lines;
}

class GoToDefinitionTool implements ICopilotTool<ISymbolLookupParams> {
	public static readonly toolName: ToolName = 'go_to_definition' as ToolName;
	public static readonly nonDeferred = true;

	prepareInvocation(options: LanguageModelToolInvocationPrepareOptions<ISymbolLookupParams>, _token: CancellationToken): PreparedToolInvocation {
		return { invocationMessage: `Finding the definition of ${options.input.symbol ?? 'a symbol'}` };
	}

	async invoke(options: LanguageModelToolInvocationOptions<ISymbolLookupParams>, _token: CancellationToken): Promise<LanguageModelToolResult> {
		const opened = await openIndex('go_to_definition');
		if (isResult(opened)) {
			return opened;
		}
		const { root, index } = opened;
		const file = relativePath(root, options.input.path);
		let symbol = options.input.symbol?.trim() ?? '';
		// An exact position goes to the language server, which binds the use to one definition.
		if (file && options.input.line && options.input.line > 0) {
			try {
				const uri = vscode.Uri.file(path.join(root, file));
				const target = await wordAt(uri, options.input.line, options.input.column, symbol);
				if (target) {
					symbol = symbol || target.word;
					const found = await vscode.commands.executeCommand<LspLocation[] | LspLocation | undefined>('vscode.executeDefinitionProvider', uri, target.position);
					const list = Array.isArray(found) ? found : found ? [found] : [];
					if (list.length > 0) {
						const lines = await describeLocations(root, list, 8);
						return textResult(`Definition of "${target.word}" from the language server:\n${lines.join('\n')}`);
					}
				}
			} catch {
				// No language server for this file. The index answers below.
			}
		}
		if (!symbol) {
			return textResult('go_to_definition needs a symbol name, or a path with a line number.');
		}
		return textResult(formatDefinitions(symbol, index.intel.definitions(symbol, file)));
	}
}

class FindReferencesTool implements ICopilotTool<ISymbolLookupParams> {
	public static readonly toolName: ToolName = 'find_references' as ToolName;
	public static readonly nonDeferred = true;

	prepareInvocation(options: LanguageModelToolInvocationPrepareOptions<ISymbolLookupParams>, _token: CancellationToken): PreparedToolInvocation {
		return { invocationMessage: `Finding references to ${options.input.symbol ?? 'a symbol'}` };
	}

	async invoke(options: LanguageModelToolInvocationOptions<ISymbolLookupParams>, _token: CancellationToken): Promise<LanguageModelToolResult> {
		const opened = await openIndex('find_references');
		if (isResult(opened)) {
			return opened;
		}
		const { root, index } = opened;
		const file = relativePath(root, options.input.path);
		let symbol = options.input.symbol?.trim() ?? '';
		if (file && options.input.line && options.input.line > 0) {
			try {
				const uri = vscode.Uri.file(path.join(root, file));
				const target = await wordAt(uri, options.input.line, options.input.column, symbol);
				if (target) {
					symbol = symbol || target.word;
					const found = await vscode.commands.executeCommand<vscode.Location[] | undefined>('vscode.executeReferenceProvider', uri, target.position);
					if (found && found.length > 0) {
						const lines = await describeLocations(root, found, 60);
						return textResult(`References to "${target.word}" from the language server (${found.length}${found.length > 60 ? ', first 60 shown' : ''}):\n${lines.join('\n')}`);
					}
				}
			} catch {
				// Fall through to the index.
			}
		}
		if (!symbol) {
			return textResult('find_references needs a symbol name, or a path with a line number.');
		}
		return textResult(formatReferences(symbol, index.intel.references(symbol, file)));
	}
}

interface IDependencyParams { path?: string; mode?: string; to?: string; depth?: number }

class DependencyGraphTool implements ICopilotTool<IDependencyParams> {
	public static readonly toolName: ToolName = 'dependency_graph' as ToolName;
	public static readonly nonDeferred = true;

	prepareInvocation(options: LanguageModelToolInvocationPrepareOptions<IDependencyParams>, _token: CancellationToken): PreparedToolInvocation {
		return { invocationMessage: `Tracing ${options.input.mode ?? 'dependents'} of ${options.input.path ?? 'a file'}` };
	}

	async invoke(options: LanguageModelToolInvocationOptions<IDependencyParams>, _token: CancellationToken): Promise<LanguageModelToolResult> {
		const opened = await openIndex('dependency_graph');
		if (isResult(opened)) {
			return opened;
		}
		const { root, index } = opened;
		const file = relativePath(root, options.input.path);
		if (!file) {
			return textResult('dependency_graph needs a workspace path.');
		}
		const depth = Math.max(1, Math.min(Number(options.input.depth) || 3, 8));
		const mode = (options.input.mode ?? 'dependents').toLowerCase();
		if (mode === 'path') {
			const target = relativePath(root, options.input.to);
			if (!target) {
				return textResult('dependency_graph mode "path" needs "to".');
			}
			const found = index.intel.dependencyPath(file, target);
			return textResult(found ? `Import path (${found.length - 1} hops):\n${found.join('\n -> ')}` : `No import path from ${file} to ${target} within 12 hops.`);
		}
		if (mode === 'dependencies') {
			const result = index.intel.dependenciesOf(file, Math.min(depth, 3));
			const barrel = index.intel.barrelTargets(file);
			return textResult(`${formatReach(`Files that ${file} imports`, result.reached, result.truncated)}${barrel.length > 0 ? `\nThis file re-exports: ${barrel.join(', ')}` : ''}`);
		}
		const result = index.intel.dependentsOf(file, depth);
		return textResult(formatReach(`Blast radius: files that import ${file}, directly or through other files`, result.reached, result.truncated));
	}
}

interface ICallGraphParams { symbol?: string; path?: string; direction?: string }

class CallGraphTool implements ICopilotTool<ICallGraphParams> {
	public static readonly toolName: ToolName = 'call_graph' as ToolName;
	public static readonly nonDeferred = true;

	prepareInvocation(options: LanguageModelToolInvocationPrepareOptions<ICallGraphParams>, _token: CancellationToken): PreparedToolInvocation {
		return { invocationMessage: `Reading the ${options.input.direction ?? 'callers'} of ${options.input.symbol ?? 'a symbol'}` };
	}

	async invoke(options: LanguageModelToolInvocationOptions<ICallGraphParams>, _token: CancellationToken): Promise<LanguageModelToolResult> {
		const opened = await openIndex('call_graph');
		if (isResult(opened)) {
			return opened;
		}
		const { root, index } = opened;
		const symbol = options.input.symbol?.trim() ?? '';
		if (!symbol) {
			return textResult('call_graph needs a symbol name.');
		}
		const file = relativePath(root, options.input.path);
		if ((options.input.direction ?? 'callers').toLowerCase() === 'callees') {
			const where = file || index.intel.definitions(symbol, '', 1)[0]?.path;
			if (!where) {
				return textResult(`"${symbol}" is not defined in the index. Pass "path" if it is.`);
			}
			return textResult(formatCallees(symbol, index.intel.callees(symbol, where)));
		}
		return textResult(formatCallers(symbol, index.intel.callers(symbol, file)));
	}
}

interface IRepoIntelParams { kind?: string; filter?: string; method?: string; path?: string; paths?: string[]; connection?: string }

const REPO_INTEL_KINDS = 'architecture, endpoints, schema, packages, env, sqlite, database, quality, docs_sync, refactor';

class RepoIntelTool implements ICopilotTool<IRepoIntelParams> {
	public static readonly toolName: ToolName = 'repo_intel' as ToolName;
	public static readonly nonDeferred = true;

	prepareInvocation(options: LanguageModelToolInvocationPrepareOptions<IRepoIntelParams>, _token: CancellationToken): PreparedToolInvocation {
		if ((options.input.kind ?? '').toLowerCase() === 'database') {
			return { invocationMessage: `Reading live database structure${options.input.connection ? ` (${options.input.connection})` : ''}` };
		}
		return { invocationMessage: `Reading repository ${options.input.kind ?? 'overview'}` };
	}

	async invoke(options: LanguageModelToolInvocationOptions<IRepoIntelParams>, _token: CancellationToken): Promise<LanguageModelToolResult> {
		const kind = (options.input.kind ?? '').toLowerCase();
		if (kind === 'sqlite') {
			return this.sqlite(options.input.path);
		}
		if (kind === 'database') {
			const blocked = blockedChatMode(options, 'repo_intel');
			if (blocked) {
				return textResult('repo_intel database is not available in Ask or Plan mode. Use the schema kind, which reads the index.');
			}
			return toolOff('repo_intel') ?? textResult(capOutput(await describeDatabase(options.input.connection, options.input.filter)));
		}
		const opened = await openIndex('repo_intel');
		if (isResult(opened)) {
			return opened;
		}
		const { index } = opened;
		const filter = options.input.filter?.trim() ?? '';
		// The first intel call of a session takes the BEFORE snapshot of the public API that docs_sync compares against.
		const hadApiBaseline = apiBaselineFor(opened.root) !== undefined;
		if (kind !== 'docs_sync') {
			ensureApiBaseline(opened.root, index.intel);
		}
		switch (kind) {
			case 'architecture':
				return textResult(formatArchitecture({ ...index.intel.architecture(), summary: (await workspaceArchitecture(opened.root))?.summary }));
			case 'endpoints': {
				const endpoints = index.intel.endpoints({ method: options.input.method, pathContains: filter, limit: 60 });
				const callers = new Map<string, Array<{ path: string; call: string; startLine: number }>>();
				for (const endpoint of endpoints.slice(0, 25)) {
					const used = index.intel.apiCallers(endpoint.route, endpoint.method.split('|')[0]);
					if (used.length > 0) {
						callers.set(`${endpoint.method} ${endpoint.route}`, used);
					}
				}
				return textResult(formatEndpoints(endpoints, callers));
			}
			case 'schema':
				return textResult(formatSchema(index.intel.dbSchema(filter || undefined)));
			case 'packages':
				return textResult(formatPackages(index.intel.packages(filter || undefined)));
			case 'env':
				return textResult(formatEnvUsage(index.intel.envUsage(), filter));
			case 'quality': {
				const targets = this.targetPaths(opened.root, options.input);
				const report = await checkQuality({ reader: index.intel, root: opened.root }, { paths: targets });
				return textResult(formatQuality(report, targets.length > 0 ? targets.join(', ') : 'the workspace (newest files first)'));
			}
			case 'docs_sync': {
				const targets = this.targetPaths(opened.root, options.input);
				if (targets.length === 0) {
					return textResult('repo_intel kind=docs_sync needs "paths": the files you changed (workspace-relative).');
				}
				const report = checkDocsSync({ intel: index.intel, root: opened.root }, targets);
				if (!hadApiBaseline) {
					ensureApiBaseline(opened.root, index.intel);
				}
				return textResult(formatDocsSync(report));
			}
			case 'refactor':
				return textResult(formatRefactorSignals(localRefactorSignals(index.intel, 20, { root: opened.root })));
			default:
				return textResult(`repo_intel "kind" must be one of: ${REPO_INTEL_KINDS}.`);
		}
	}

	/** The files or folders a quality or docs_sync request names: `paths`, else `path`, else `filter`. */
	private targetPaths(root: string, input: IRepoIntelParams): string[] {
		const raw = [...(Array.isArray(input.paths) ? input.paths : []), input.path ?? ''].map(item => relativePath(root, String(item)));
		return [...new Set(raw.filter(Boolean))].slice(0, 40);
	}

	/** Structure of a SQLite database file in the workspace. Opened read-only; no rows are read. */
	private sqlite(input: string | undefined): LanguageModelToolResult {
		const off = toolOff('repo_intel');
		if (off) {
			return off;
		}
		const root = workspaceRoot();
		if (!root) {
			return textResult('Open a folder before using repo_intel.');
		}
		const resolved = resolveInWorkspace(root, input ?? '');
		if (typeof resolved !== 'string') {
			return textResult(resolved.error);
		}
		try {
			return textResult(capOutput(formatSqlite(path.relative(root, resolved), introspectSqlite(resolved))));
		} catch (error) {
			return textResult(`Could not read ${input} as a SQLite database: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
}

ToolRegistry.registerTool(SymbolOutlineTool);
ToolRegistry.registerTool(GoToDefinitionTool);
ToolRegistry.registerTool(FindReferencesTool);
ToolRegistry.registerTool(DependencyGraphTool);
ToolRegistry.registerTool(CallGraphTool);
ToolRegistry.registerTool(RepoIntelTool);
