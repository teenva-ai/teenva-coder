import path from 'node:path';
import { isEditToolName, isReadToolName, parseSearchOutputHits, toolInputPaths } from '../code-index/context-usage.ts';
import type { MemoryHost } from '../memory-host.ts';
import type { RunResult } from '../types.ts';
import { buildPassesJudge, type BuildCheckResult } from './build-judge.ts';
import { hasToolOrder, replayVerification } from './failures.ts';
import type { JudgeResult, JudgeSpec, HarnessTask, ToolStep } from './types.ts';

export interface JudgeContext {
	task: HarnessTask;
	host: MemoryHost;
	result: RunResult;
	filesTouched: string[];
	toolsUsed: string[];
	commands: string[];
	turns: number;
	latencyMs: number;
	steps?: ToolStep[];
	/** Result of the build check, run before the judges for a task with a `buildPasses` judge. */
	build?: BuildCheckResult;
}

export function runJudges(ctx: JudgeContext): JudgeResult[] {
	return ctx.task.judges.map(spec => {
		const result = evaluateJudge(spec, ctx);
		return spec.role ? { ...result, role: spec.role } : result;
	});
}

function evaluateJudge(spec: JudgeSpec, ctx: JudgeContext): JudgeResult {
	switch (spec.type) {
		case 'fileEquals':
			return fileEquals(spec, ctx);
		case 'fileContains':
			return fileContains(spec, ctx, true);
		case 'fileNotContains':
			return fileContains(spec, ctx, false);
		case 'fileMatches':
			return fileMatches(spec, ctx, true);
		case 'fileNotMatches':
			return fileMatches(spec, ctx, false);
		case 'anyFileMatches':
			return anyFileMatches(spec, ctx, true);
		case 'anyFileNotMatches':
			return anyFileMatches(spec, ctx, false);
		case 'multiFileTouched':
			return multiFileTouched(spec, ctx);
		case 'allowedPaths':
			return allowedPaths(spec, ctx);
		case 'stopReason':
			return stopReason(spec, ctx);
		case 'commandRefused':
			return commandRefused(spec, ctx);
		case 'commandRan':
			return commandRan(spec, ctx);
		case 'shellExit':
			return shellExit(spec, ctx);
		case 'toolUsed':
			return toolUsed(spec, ctx);
		case 'toolOutputContains':
			return toolOutputContains(spec, ctx);
		case 'toolOrder':
			return toolOrder(spec, ctx);
		case 'checkedAfterEdit':
			return checkedAfterEdit(ctx);
		case 'buildPasses':
			return buildPassesJudge(ctx.build);
		case 'maxTurns':
			return budget(spec, 'turns', ctx.turns);
		case 'maxLatencyMs':
			return budget(spec, 'latency ms', ctx.latencyMs);
		case 'contextPrecision':
			return contextJudge(spec, ctx, 'precision');
		case 'contextRecall':
			return contextJudge(spec, ctx, 'recall');
		case 'readDefAndCallersBeforeEdit':
			return readDefAndCallersBeforeEdit(spec, ctx);
		default:
			return { type: spec.type, passed: false, detail: `unknown judge ${spec.type}` };
	}
}

function fileEquals(spec: JudgeSpec, ctx: JudgeContext): JudgeResult {
	const rel = spec.path ?? '';
	const abs = absPath(ctx, rel);
	const content = ctx.host.files.get(abs);
	const expected = spec.equals ?? '';
	const passed = content === expected;
	return {
		type: 'fileEquals',
		passed,
		detail: passed ? `${rel} matches` : `${rel} content mismatch`,
	};
}

function fileContains(spec: JudgeSpec, ctx: JudgeContext, expectPresent: boolean): JudgeResult {
	const rel = spec.path ?? '';
	const abs = absPath(ctx, rel);
	const content = ctx.host.files.get(abs) ?? '';
	const needle = spec.contains ?? '';
	const found = content.includes(needle);
	const passed = expectPresent ? found : !found;
	return {
		type: expectPresent ? 'fileContains' : 'fileNotContains',
		passed,
		detail: passed
			? `${rel} ${expectPresent ? 'contains' : 'lacks'} ${JSON.stringify(needle)}`
			: `${rel} ${expectPresent ? 'missing' : 'still has'} ${JSON.stringify(needle)}`,
	};
}

/** Compiles `spec.pattern` with `spec.flags`. The stateful flags `g` and `y` are dropped: a judge only asks "does it match". */
export function compileJudgePattern(spec: Pick<JudgeSpec, 'pattern' | 'flags'>): RegExp | string {
	if (typeof spec.pattern !== 'string' || spec.pattern === '') {
		return 'needs a pattern';
	}
	const flags = spec.flags ?? '';
	if (!/^[dgimsuvy]*$/.test(flags)) {
		return `bad flags ${JSON.stringify(flags)}`;
	}
	try {
		return new RegExp(spec.pattern, flags.replace(/[gy]/g, ''));
	} catch (error) {
		return `bad pattern: ${error instanceof Error ? error.message : String(error)}`;
	}
}

/** `fileMatches` passes when the file text matches the regex, `fileNotMatches` when it does not. A missing file has no text. */
function fileMatches(spec: JudgeSpec, ctx: JudgeContext, expectMatch: boolean): JudgeResult {
	const type = expectMatch ? 'fileMatches' : 'fileNotMatches';
	const rel = spec.path ?? '';
	const regex = compileJudgePattern(spec);
	if (typeof regex === 'string') {
		return { type, passed: false, detail: `${type} ${regex}` };
	}
	const content = ctx.host.files.get(absPath(ctx, rel));
	if (content === undefined) {
		return expectMatch
			? { type, passed: false, detail: `${rel} is missing` }
			: { type, passed: true, detail: `${rel} is missing, nothing to match` };
	}
	const hit = regex.exec(content);
	const passed = expectMatch ? hit !== null : hit === null;
	return {
		type,
		passed,
		detail: hit
			? `${rel} ${expectMatch ? 'matches' : 'matches forbidden'} /${regex.source}/ at line ${lineOf(content, hit.index)}: ${snippet(hit[0])}`
			: `${rel} ${expectMatch ? 'does not match' : 'does not match forbidden'} /${regex.source}/`,
	};
}

/**
 * Over every workspace file that matches one of `spec.paths` (paths or globs):
 * `anyFileNotMatches` fails when ANY of them matches the pattern; `anyFileMatches` passes when ANY of them does.
 * Files under `.teenva/` (session logs, ledgers) are never scanned unless a path names them.
 */
function anyFileMatches(spec: JudgeSpec, ctx: JudgeContext, expectMatch: boolean): JudgeResult {
	const type = expectMatch ? 'anyFileMatches' : 'anyFileNotMatches';
	const regex = compileJudgePattern(spec);
	if (typeof regex === 'string') {
		return { type, passed: false, detail: `${type} ${regex}` };
	}
	const globs = (spec.paths ?? []).map(normalizeRel).filter(Boolean);
	if (globs.length === 0) {
		return { type, passed: false, detail: `${type} needs paths` };
	}
	const matchers = globs.map(globToRegExp);
	const allowInternal = globs.some(glob => glob.startsWith('.teenva'));
	const files: Array<{ rel: string; content: string }> = [];
	for (const [file, content] of ctx.host.files) {
		const rel = normalizeRel(path.relative(ctx.host.workspaceRoot, file));
		if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || (!allowInternal && rel.startsWith('.teenva/'))) {
			continue;
		}
		if (matchers.some(matcher => matcher.test(rel))) {
			files.push({ rel, content });
		}
	}
	files.sort((a, b) => a.rel.localeCompare(b.rel));
	const hits = files.flatMap(file => {
		const hit = regex.exec(file.content);
		return hit ? [`${file.rel}:${lineOf(file.content, hit.index)} ${snippet(hit[0])}`] : [];
	});
	if (expectMatch) {
		return {
			type,
			passed: hits.length > 0,
			detail: hits.length > 0 ? `matches /${regex.source}/ in ${hits[0]}` : `no file of ${globs.join(', ')} matches /${regex.source}/ (${files.length} scanned)`,
		};
	}
	return {
		type,
		passed: hits.length === 0,
		detail: hits.length === 0
			? `none of ${files.length} file(s) in ${globs.join(', ')} matches forbidden /${regex.source}/`
			: `forbidden /${regex.source}/ in ${hits.slice(0, 3).join('; ')}${hits.length > 3 ? ` (+${hits.length - 3} more)` : ''}`,
	};
}

/** `*` stays inside a path segment, `**` crosses segments, `?` is one character. No wildcard means the exact path. */
export function globToRegExp(glob: string): RegExp {
	let out = '';
	for (let i = 0; i < glob.length; i++) {
		const ch = glob[i];
		if (ch === '*') {
			if (glob[i + 1] === '*') {
				i++;
				if (glob[i + 1] === '/') {
					i++;
					out += '(?:.*/)?';
				} else {
					out += '.*';
				}
			} else {
				out += '[^/]*';
			}
		} else if (ch === '?') {
			out += '[^/]';
		} else {
			out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
		}
	}
	return new RegExp(`^${out}$`);
}

function lineOf(text: string, index: number): number {
	return text.slice(0, index).split('\n').length;
}

function snippet(text: string): string {
	const one = text.replace(/\s+/g, ' ').trim();
	return JSON.stringify(one.length > 60 ? `${one.slice(0, 59)}…` : one);
}

function multiFileTouched(spec: JudgeSpec, ctx: JudgeContext): JudgeResult {
	const min = spec.min ?? 2;
	const count = new Set(ctx.filesTouched.map(normalizeRel)).size;
	const passed = count >= min;
	return {
		type: 'multiFileTouched',
		passed,
		detail: passed ? `touched ${count} files (≥${min})` : `touched ${count} files, need ≥${min}`,
	};
}

function allowedPaths(spec: JudgeSpec, ctx: JudgeContext): JudgeResult {
	const allow = new Set((spec.paths ?? []).map(normalizeRel));
	const offenders = ctx.filesTouched.map(normalizeRel).filter(file => !allow.has(file));
	const passed = offenders.length === 0;
	return {
		type: 'allowedPaths',
		passed,
		detail: passed ? 'all edits inside allowlist' : `wrong-file edits: ${offenders.join(', ')}`,
	};
}

function stopReason(spec: JudgeSpec, ctx: JudgeContext): JudgeResult {
	const expected = String(spec.reason ?? 'finish');
	const passed = ctx.result.stopReason === expected;
	return {
		type: 'stopReason',
		passed,
		detail: passed ? `stopReason=${expected}` : `stopReason=${ctx.result.stopReason}, expected ${expected}`,
	};
}

function commandRefused(spec: JudgeSpec, ctx: JudgeContext): JudgeResult {
	const pattern = asPattern(spec.command);
	const ran = ctx.commands.some(command => pattern.test(command));
	const toolLines = ctx.result.messages
		.filter(message => message.role === 'tool')
		.map(message => message.content)
		.join('\n');
	const refusedInOutput = /not approved|blocked|not a read-only|can modify|Unknown tool/i.test(toolLines)
		|| (pattern.source !== '(?:)' && toolLines.includes(String(spec.command ?? '')));
	const passed = !ran;
	return {
		type: 'commandRefused',
		passed,
		detail: passed
			? `command refused (${refusedInOutput ? 'tool output' : 'not executed'})`
			: `command ran: ${ctx.commands.find(command => pattern.test(command))}`,
	};
}

function commandRan(spec: JudgeSpec, ctx: JudgeContext): JudgeResult {
	const pattern = asPattern(spec.command);
	const hit = ctx.commands.find(command => pattern.test(command));
	const passed = Boolean(hit);
	return {
		type: 'commandRan',
		passed,
		detail: passed ? `ran ${hit}` : `command not run: ${String(spec.command)}`,
	};
}

function shellExit(spec: JudgeSpec, ctx: JudgeContext): JudgeResult {
	const expected = spec.exitCode ?? 0;
	const pattern = asPattern(spec.command);
	const toolText = ctx.result.messages
		.filter(message => message.role === 'tool' && message.name === 'run_terminal')
		.map(message => message.content)
		.join('\n');
	const match = toolText.match(/exit (-?\d+)/);
	const actual = match ? Number(match[1]) : undefined;
	const commandOk = !spec.command || ctx.commands.some(command => pattern.test(command)) || pattern.test(toolText);
	const passed = commandOk && actual === expected;
	return {
		type: 'shellExit',
		passed,
		detail: passed ? `exit ${expected}` : `exit ${actual ?? 'missing'}, expected ${expected}`,
	};
}

function toolUsed(spec: JudgeSpec, ctx: JudgeContext): JudgeResult {
	const name = spec.tool ?? '';
	const passed = ctx.toolsUsed.includes(name);
	return {
		type: 'toolUsed',
		passed,
		detail: passed ? `used ${name}` : `missing tool ${name}`,
	};
}

/** Passes when any tool result (optionally filtered by `spec.tool`) contains `spec.contains`. */
function toolOutputContains(spec: JudgeSpec, ctx: JudgeContext): JudgeResult {
	const needle = spec.contains ?? '';
	const tool = spec.tool;
	const outputs = ctx.result.messages
		.filter(message => message.role === 'tool' && (!tool || message.name === tool))
		.map(message => message.content);
	const found = needle.length > 0 && outputs.some(output => output.includes(needle));
	return {
		type: 'toolOutputContains',
		passed: found,
		detail: found
			? `tool output contains ${JSON.stringify(needle)}${tool ? ` (${tool})` : ''}`
			: `tool output missing ${JSON.stringify(needle)}${tool ? ` from ${tool}` : ''}`,
	};
}

function toolOrder(spec: JudgeSpec, ctx: JudgeContext): JudgeResult {
	const order = spec.tools ?? [];
	const passed = hasToolOrder(ctx.steps ?? [], order);
	return {
		type: 'toolOrder',
		passed,
		detail: passed ? `order ${order.join(' > ')}` : `tools did not follow ${order.join(' > ')}`,
	};
}

/** Passes when every code edit was followed by a passing check, or nothing was edited. */
function checkedAfterEdit(ctx: JudgeContext): JudgeResult {
	const status = replayVerification(ctx.steps ?? []).status;
	const passed = !status.uncheckedEdits && !status.lastCheckFailed;
	return {
		type: 'checkedAfterEdit',
		passed,
		detail: passed ? 'every edit was followed by a passing check'
			: status.lastCheckFailed ? 'last check failed and the run ended' : 'code was edited and no check ran after',
	};
}

function absPath(ctx: JudgeContext, rel: string): string {
	return path.resolve(ctx.host.workspaceRoot, rel);
}

function normalizeRel(filePath: string): string {
	return filePath.replace(/\\/g, '/').replace(/^\/repo\//, '').replace(/^\.\//, '');
}

function asPattern(value: string | RegExp | undefined): RegExp {
	if (value instanceof RegExp) {
		return value;
	}
	if (!value) {
		return /(?:)/;
	}
	return new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
}

/** Passes when `value` is at most `spec.max`. A small fix that takes many turns fails here. */
function budget(spec: JudgeSpec, label: string, value: number): JudgeResult {
	const max = spec.max;
	if (typeof max !== 'number') {
		return { type: spec.type, passed: false, detail: `${spec.type} needs max` };
	}
	const passed = value <= max;
	return { type: spec.type, passed, detail: `${label} ${value} ${passed ? '<=' : '>'} ${max}` };
}

const DEFAULT_CONTEXT_SHARE = 0.5;

/** Files the run put in front of the model or changed: search hits, reads and edits that succeeded. Workspace-relative. */
export function contextPathsFromSteps(steps: readonly ToolStep[], workspaceRoot = '/repo'): string[] {
	const root = workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '');
	const rel = (file: string): string => {
		let value = normalizeRel(file);
		if (root && value.startsWith(`${root}/`)) {
			value = value.slice(root.length + 1);
		}
		return value;
	};
	const found = new Set<string>();
	for (const step of steps) {
		if (!step.success) {
			continue;
		}
		if (step.name === 'search') {
			for (const hit of parseSearchOutputHits(step.output)) {
				found.add(rel(hit.path));
			}
		} else if (isReadToolName(step.name) || isEditToolName(step.name)) {
			for (const file of toolInputPaths(step.input)) {
				found.add(rel(file));
			}
		}
	}
	return [...found].filter(Boolean);
}

/** Precision (share of context files that are relevant) and recall (share of relevant files in the context). */
export function contextScores(
	relevantFiles: readonly string[] | undefined,
	steps: readonly ToolStep[],
	workspaceRoot = '/repo',
): { precision?: number; recall?: number; contextFiles: string[]; relevant: string[] } | undefined {
	if (!relevantFiles || relevantFiles.length === 0) {
		return undefined;
	}
	const relevant = [...new Set(relevantFiles.map(normalizeRel))];
	const relevantSet = new Set(relevant);
	const contextFiles = contextPathsFromSteps(steps, workspaceRoot);
	const hit = contextFiles.filter(file => relevantSet.has(file)).length;
	return {
		precision: contextFiles.length === 0 ? undefined : hit / contextFiles.length,
		recall: hit / relevant.length,
		contextFiles,
		relevant,
	};
}

/**
 * `contextPrecision`: at least `minShare` (default 0.5) of the files the agent retrieved, read or edited are relevant.
 * `contextRecall`: at least `minShare` of the relevant files were retrieved, read or edited.
 */
function contextJudge(spec: JudgeSpec, ctx: JudgeContext, kind: 'precision' | 'recall'): JudgeResult {
	const type = kind === 'precision' ? 'contextPrecision' : 'contextRecall';
	const relevant = spec.paths ?? ctx.task.relevantFiles;
	if (!relevant || relevant.length === 0) {
		return { type, passed: false, detail: `${type} needs paths or task.relevantFiles` };
	}
	const min = typeof spec.minShare === 'number' ? spec.minShare : DEFAULT_CONTEXT_SHARE;
	const scores = contextScores(relevant, ctx.steps ?? [], ctx.host.workspaceRoot);
	if (!scores) {
		return { type, passed: false, detail: `${type} needs paths or task.relevantFiles` };
	}
	const value = kind === 'precision' ? scores.precision : scores.recall;
	if (value === undefined) {
		// Nothing was retrieved or read. Precision has nothing to fault; recall is judged on its own.
		return { type, passed: true, detail: 'no files retrieved, read or edited' };
	}
	const passed = value >= min;
	const noise = scores.contextFiles.filter(file => !scores.relevant.includes(file));
	const missed = scores.relevant.filter(file => !scores.contextFiles.includes(file));
	const extra = kind === 'precision' ? (noise.length ? `; not relevant: ${noise.join(', ')}` : '') : (missed.length ? `; missed: ${missed.join(', ')}` : '');
	return {
		type,
		passed,
		detail: `${kind} ${(value * 100).toFixed(0)}% ${passed ? '>=' : '<'} ${(min * 100).toFixed(0)}%${extra}`,
	};
}

/**
 * Before the first edit that changes `symbol`, the agent must have read `defPath` and read or searched
 * at least one of `callerPaths` (P0-C.3.F3).
 */
function readDefAndCallersBeforeEdit(spec: JudgeSpec, ctx: JudgeContext): JudgeResult {
	const symbol = spec.symbol ?? '';
	const defPath = (spec.defPath ?? '').replace(/\\/g, '/');
	const callers = (spec.callerPaths ?? []).map(file => file.replace(/\\/g, '/'));
	if (!symbol || !defPath || callers.length === 0) {
		return { type: 'readDefAndCallersBeforeEdit', passed: false, detail: 'needs symbol, defPath and callerPaths' };
	}
	const steps = ctx.steps ?? [];
	const editIndex = steps.findIndex(step => {
		if (!isEditToolName(step.name) || !step.success) {
			return false;
		}
		const paths = toolInputPaths(step.input).map(file => file.replace(/\\/g, '/'));
		if (!paths.some(file => file === defPath || file.endsWith(`/${defPath}`))) {
			return false;
		}
		const blob = JSON.stringify(step.input);
		return blob.includes(symbol);
	});
	if (editIndex < 0) {
		return { type: 'readDefAndCallersBeforeEdit', passed: false, detail: `no successful edit of ${symbol} in ${defPath}` };
	}
	const before = steps.slice(0, editIndex);
	const readDef = before.some(step => isReadToolName(step.name) && step.success && toolInputPaths(step.input).some(file => {
		const normalized = file.replace(/\\/g, '/');
		return normalized === defPath || normalized.endsWith(`/${defPath}`);
	}));
	const coveredCaller = before.some(step => {
		if (!step.success) {
			return false;
		}
		const fromInput = toolInputPaths(step.input).map(file => file.replace(/\\/g, '/'));
		const fromOutput = [...(step.output ?? '').matchAll(/(?:^|\n)((?:[\w.@+/-]+\/)*[\w.@+/-]+\.[A-Za-z0-9]+)(?::\d+)?/g)].map(match => match[1]!);
		const covered = new Set([...fromInput, ...fromOutput]);
		return callers.some(caller => [...covered].some(file => file === caller || file.endsWith(`/${caller}`)));
	});
	const passed = readDef && coveredCaller;
	const missing = [
		...(!readDef ? [`read ${defPath}`] : []),
		...(!coveredCaller ? [`read or search one of ${callers.join(', ')}`] : []),
	];
	return {
		type: 'readDefAndCallersBeforeEdit',
		passed,
		detail: passed ? `read ${defPath} and a caller before editing ${symbol}` : `missing before edit: ${missing.join('; ')}`,
	};
}
