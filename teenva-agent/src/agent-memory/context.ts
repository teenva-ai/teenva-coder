import { CHARS_PER_TOKEN, estimateTokens, packContext } from '../code-index/context-pack.ts';
import type { CodeIndexHit } from '../code-index/store.ts';
import { isTestPath } from '../test-tool.ts';
import { isNotable } from './index-source.ts';
import type { SearchHit } from './search.ts';
import { pathsIn, type TaskState } from './task-state.ts';
import { clip, relativePath, type LineRange } from './text.ts';
import { findSymbol, focusOf, selectParts, symbolAt, type FileTree } from './tree.ts';
import type { WorkspaceMemory } from './workspace.ts';

export interface ContextBudget {
	system: number;
	tools: number;
	task: number;
	code: number;
	recent: number;
	free: number;
}

const BASE = 46_000;

/** The shares of the compaction limit. */
export function contextBudget(limit: number): ContextBudget {
	const scale = limit / BASE;
	const part = (value: number) => Math.floor(value * scale);
	return { system: part(4_000), tools: part(6_000), task: part(2_500), code: part(12_000), recent: part(10_000), free: part(11_500) };
}

export interface WorkingCode {
	text: string;
	shown: Array<{ path: string; hash: string; ranges: LineRange[] }>;
}

const MAX_FULL = 4;

function rank(hit: SearchHit, task: TaskState, failing: ReadonlySet<string>): number {
	let score = hit.score;
	if (!failing.has(hit.path) && !task.edits.some(item => item.path === hit.path)) {
		if (isTestPath(hit.path) || /(?:^|\/)(?:tests?|__tests__|e2e)\//.test(hit.path)) {
			score *= 0.5;
		}
		if (/(?:^|\/)index\.[cm]?[jt]sx?$/.test(hit.path)) {
			score *= 0.4;
		}
		if (/\.(?:md|json|lock)$/.test(hit.path)) {
			score *= 0.5;
		}
	}
	if (hit.endLine !== undefined && hit.endLine - hit.startLine <= 3) {
		score *= 0.5;
	}
	if (failing.has(hit.path)) {
		score *= 1.8;
	}
	const edit = task.edits.filter(item => item.path === hit.path).at(-1);
	if (edit) {
		score *= task.step - edit.step <= 6 ? 1.6 : 1.1;
	}
	const read = task.reads.of(hit.path).filter(item => item.callId).at(-1);
	if (read) {
		score *= task.step - read.step <= 4 ? 1.5 : 1.15;
	}
	if (task.findingsFor(hit.path).some(item => !item.symbol || item.symbol === hit.symbol)) {
		score *= 1.2;
	}
	const finished = task.steps.filter(step => /complete|done/i.test(step.status));
	const name = (hit.symbol || hit.path.split('/').at(-1) || '').toLowerCase();
	if (name.length > 3 && finished.some(step => step.text.toLowerCase().includes(name)) && !task.currentStep?.text.toLowerCase().includes(name)) {
		score *= 0.6;
	}
	return score;
}

/** Chooses the code for the next steps: search, tree, graph, task ranking and budget. */
export async function buildWorkingCode(workspace: WorkspaceMemory, task: TaskState, tokens: number): Promise<WorkingCode> {
	const empty: WorkingCode = { text: '', shown: [] };
	if (tokens < 200) {
		return empty;
	}
	const query = task.query();
	const taskPaths = task.taskPaths();
	const check = task.lastCheck;
	const failing = new Set<string>();
	if (check && !check.passed) {
		for (const file of pathsIn(check.errors.join('\n'))) {
			const path = relativePath(workspace.root, file);
			if (path) {
				failing.add(path);
			}
		}
	}

	const candidates = new Map<string, SearchHit>();
	const offer = (hit: SearchHit) => {
		const key = `${hit.path}\0${hit.symbol || hit.startLine}`;
		const known = candidates.get(key);
		if (!known || known.score < hit.score) {
			candidates.set(key, hit);
		}
	};
	try {
		for (const hit of workspace.search?.search(query, { limit: 12, taskPaths }) ?? []) {
			offer(hit);
		}
	} catch {
		// The files the task already used are enough to go on.
	}
	// The files the agent read first and most often are usually the heart of the task.
	const order = [...new Set(task.reads.all.filter(item => item.callId).map(item => item.path))];
	for (const path of [...failing, ...taskPaths]) {
		const edit = task.edits.filter(item => item.path === path).at(-1);
		const reads = task.reads.of(path).filter(item => item.callId && item.ranges.length);
		const range = edit?.range ?? reads.at(-1)?.ranges[0];
		const place = order.indexOf(path);
		const early = place >= 0 ? 0.5 / (1 + place / 3) : 0;
		offer({ path, symbol: '', startLine: range?.[0] ?? 1, endLine: range?.[1], score: 0.7 + early + Math.min(0.4, reads.length * 0.1) });
	}
	const ranked = [...candidates.values()]
		.map(hit => ({ ...hit, score: rank(hit, task, failing) }))
		.sort((a, b) => b.score - a.score);

	const trees = new Map<string, FileTree>();
	const hashes = new Map<string, string>();
	const full: CodeIndexHit[] = [];
	const perFile = new Map<string, number>();
	const linesEach = Math.min(90, Math.max(20, Math.floor(tokens * 0.75 * CHARS_PER_TOKEN / 45 / MAX_FULL)));
	const most = tokens >= 6_000 ? MAX_FULL + 2 : MAX_FULL;
	for (const hit of ranked) {
		if (perFile.size >= most || trees.size >= most + 8) {
			break;
		}
		if ((perFile.get(hit.path) ?? 0) >= 1) {
			continue;
		}
		let tree = trees.get(hit.path);
		if (!tree) {
			const file = await workspace.file(hit.path);
			tree = file ? await workspace.tree(hit.path) : undefined;
			if (!file || !tree) {
				continue;
			}
			trees.set(hit.path, tree);
			hashes.set(hit.path, file.hash);
		}
		const named = hit.symbol ? findSymbol(tree, hit.symbol) : undefined;
		const notable = named && named.name === hit.symbol && isNotable(named.kind, named.start, named.end) && named.end - named.start > 3;
		const anchors = [...(notable ? [named.start] : []), ...task.anchors(hit.path), ...task.edits.filter(item => item.path === hit.path && item.range).map(item => item.range![0])];
		const focus = focusOf(`${notable ? `\`${hit.symbol}\`\n` : ''}${query}`, anchors);
		const parts = selectParts(tree, focus, linesEach).filter(part => part.range[1] - part.range[0] >= 4);
		if (parts.length === 0) {
			continue;
		}
		perFile.set(hit.path, 1);
		for (const part of parts.slice(0, 2)) {
			full.push({ path: hit.path, symbol: part.node.kind === 'lines' ? '' : part.node.name, startLine: part.range[0], endLine: part.range[1], text: '', lane: 'symbol', score: hit.score });
		}
	}
	if (full.length === 0) {
		return empty;
	}

	const packed = packContext(full, {
		tokenBudget: Math.floor(tokens * 0.8),
		maxSnippetLines: Math.max(40, linesEach),
		maxSignatureFiles: 0,
		readSpan: (path, start, end) => trees.get(path)?.lines.slice(start - 1, end).join('\n'),
	});
	const shown = packed.files.map(file => ({ path: file.path, hash: hashes.get(file.path)!, ranges: file.ranges }));
	const sections = [packed.text.trim()];

	let left = tokens - packed.tokens;
	const related: string[] = [];
	try {
		const seeds = full.map(hit => ({ path: hit.path, symbol: hit.symbol || undefined, line: hit.startLine, score: hit.score }));
		for (const neighbour of workspace.graph?.spread(seeds) ?? []) {
			if ((trees.has(neighbour.path) && !neighbour.symbol) || await workspace.hidden(neighbour.path)) {
				continue;
			}
			const outline = (workspace.index?.outline(neighbour.path) ?? []).filter(item => isNotable(item.kind, item.startLine, item.endLine));
			const symbol = outline.find(item => item.name === neighbour.symbol)
				?? (neighbour.line ? outline.filter(item => item.startLine <= neighbour.line! && item.endLine >= neighbour.line!).at(-1) : undefined);
			const line = symbol
				? `- ${neighbour.path} L${symbol.startLine}-${Math.max(symbol.startLine, symbol.endLine)} ${clip(symbol.signature || `${symbol.kind} ${symbol.name}`, 140)}${symbol.doc ? ` // ${clip(symbol.doc.split('\n')[0], 80)}` : ''} (${neighbour.kind} ${neighbour.via})`
				: `- ${neighbour.path} (${neighbour.kind} ${neighbour.via})`;
			related.push(line);
		}
	} catch {
		// Related code is a bonus.
	}
	const names: string[] = [];
	for (const path of new Set(ranked.map(hit => hit.path))) {
		if (names.length >= 8) {
			break;
		}
		if (!trees.has(path) && !related.some(line => line.startsWith(`- ${path}`)) && !await workspace.hidden(path)) {
			names.push(path);
		}
	}
	const extra: string[] = [];
	for (const line of related) {
		const cost = estimateTokens(line);
		if (cost > left) {
			break;
		}
		extra.push(line);
		left -= cost;
	}
	if (extra.length > 0) {
		sections.push(`Related:\n${extra.join('\n')}`);
	}
	if (names.length > 0 && estimateTokens(names.join(', ')) < left) {
		sections.push(`Also relevant: ${names.join(', ')}`);
	}
	return { text: sections.filter(Boolean).join('\n\n'), shown };
}

/** The symbol name at a line, when the tree is known. */
export function symbolName(tree: FileTree | undefined, line: number): string | undefined {
	const symbol = tree ? symbolAt(tree, line) : undefined;
	return symbol && symbol.kind !== 'lines' ? symbol.name : undefined;
}

/** The block that replaces the model's summary. */
export function memorySummary(task: TaskState, code: WorkingCode, budget: ContextBudget, options: { includeRequest: boolean; brake: boolean }): string {
	const parts: string[] = [];
	if (options.includeRequest) {
		parts.push(`Task: ${task.request}`);
		if (task.corrections.length > 0) {
			parts.push(`Later from the user: ${task.corrections.join('\n')}`);
		}
	}
	const state = task.render(Math.floor(budget.task * CHARS_PER_TOKEN));
	if (state) {
		parts.push(state);
	}
	if (code.text) {
		parts.push(`Working code (current content, already read for you):\n${code.text}`);
	}
	parts.push(options.brake
		? `You have gone over the same ground. Act on the current step now${task.currentStep ? `: ${task.currentStep.text}` : ''}.`
		: 'Continue the task from here. Do not read again what is shown above.');
	return parts.join('\n\n');
}
