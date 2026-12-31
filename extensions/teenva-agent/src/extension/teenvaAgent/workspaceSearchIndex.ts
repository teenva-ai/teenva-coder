/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import path from 'node:path';
import * as vscode from 'vscode';
import {
	CodeIndexStore,
	SCAVENGE_MODEL_ID,
	codeIndexDbPath,
	loadIgnoreFromFiles,
	recordRetrievalLatency,
	runEmbedQueue,
	shouldExcludePath,
	vscodeExcludeGlob,
	type CodeIndexHit,
	type ArchitectureInfo,
	type CodeIndexUpsertResult,
	type IgnoreSet,
	type ScanCoverage,
} from '../../../../../teenva-agent/src/index.ts';
import { useCopilotAgentLoop } from './copilotLoopSetting';
import { currentRevision, fetchArchitectureSummaryRemote, queueCodeIndexDelete, queueCodeIndexSync, reconcileCodeIndex, scheduleSettled, setMirrorSettledListener } from './codeIndexSync';
import { teenvaIndexFileCap, teenvaRemoteArchitectureSummary } from './teenvaSettings';
import { editorEmbedder, ensureEmbeddingInstall, onLocalEmbeddingsReady } from './modelInstallHost';
import { formatHitsWithSnippets, type HitSnippetOptions } from './preRetrieval';
import { activeEditorPaths, SourceLines } from './retrievalSources';

/** Files larger than this are skipped, not truncated. Big source files are chunked in windows instead of cut at the head. */
const MAX_FILE_BYTES = 2_000_000;
const SOURCE_EXTENSIONS = 'ts,tsx,js,jsx,mjs,cjs,py,go,rs,java,kt,kts,scala,swift,rb,php,cs,cpp,cc,c,h,hpp,dart,lua,sh,bash,zsh,md,sql,prisma,graphql,gql,proto,tf,tfvars,hcl,toml,json,jsonc,yml,yaml,xml,gradle,ini,cfg,conf,env,example,svelte,vue,astro,css,scss,sass,less';
/** Files named without an extension, or by a prefix, that carry build and deployment structure. */
const SOURCE_NAMES = 'Dockerfile,Dockerfile.*,*.Dockerfile,Makefile,makefile,GNUmakefile,Justfile,Procfile,Jenkinsfile,Rakefile,Gemfile,Vagrantfile,CMakeLists.txt,go.mod,Cargo.toml,.env.example,.env.sample,.env.template';
// One flat brace group: nested groups are not reliably expanded by every glob matcher.
const SOURCE_GLOBS = `**/{${SOURCE_EXTENSIONS.split(',').map(ext => `*.${ext}`).join(',')},${SOURCE_NAMES}}`;
const EXCLUDE = vscodeExcludeGlob(['**/.teenva/**']);
/** Paths changed on disk by something other than the editor are batched this long before they are indexed. */
const WATCH_DEBOUNCE_MS = 700;
/** More changed paths than this in one burst (a branch switch, a codegen run) trigger one full pass instead. */
const WATCH_BURST_LIMIT = 300;
const ARCHITECTURE_CACHE = path.join('.teenva', 'architecture.json');

let store: CodeIndexStore | undefined;
let builtFor: string | undefined;
let listening = false;
let building: Promise<void> | undefined;
let ignoreSet: IgnoreSet | undefined;
let gitTimer: ReturnType<typeof setTimeout> | undefined;
let coverage: ScanCoverage | undefined;
let coverageWarnedFor: string | undefined;
let watchTimer: ReturnType<typeof setTimeout> | undefined;
const watchDirty = new Set<string>();
let watchBurst = false;
let lastRevision = '';
/** Bumped whenever indexed content changes. Lets per-turn caches know their retrieved code may be stale. */
let indexGeneration = 0;

type ChangeListener = (root: string, paths: readonly string[] | undefined) => void;
const changeListeners = new Set<ChangeListener>();

/** Called after changed files were indexed again. `paths` is undefined when many files changed. */
export function onWorkspaceIndexChange(listener: ChangeListener): () => void {
	changeListeners.add(listener);
	return () => { changeListeners.delete(listener); };
}

function announceChange(root: string, paths: readonly string[] | undefined): void {
	for (const listener of changeListeners) {
		try {
			listener(root, paths);
		} catch {
			// A listener must not stop indexing.
		}
	}
}

export function workspaceIgnoreSet(root: string): IgnoreSet | undefined {
	return builtFor === root ? ignoreSet : undefined;
}

/** Indexes one file at once, so the next lookup sees an edit. */
export async function reindexWorkspaceFile(root: string, relative: string, text: string): Promise<void> {
	const index = store;
	if (!index || builtFor !== root || shouldExcludePath(relative, ignoreSet) || !isIndexablePath(relative)) {
		return;
	}
	await indexText(root, index, relative, text);
}

/** A string that changes when the open workspace's index content changes. Empty when no index is built for `root`. */
export function workspaceIndexRevision(root: string): string {
	return store && builtFor === root ? `${store.fileCount()}:${indexGeneration}:${lastRevision}` : '';
}
/** The backend's prose summary for the open workspace. Kept beside the cached facts so it survives a restart. */
let remoteSummary: { root: string; text: string; hash: string; checkedAt: number } | undefined;
let summaryInFlight = false;
/** An existing summary is not re-requested more often than this. A repository changes faster than prose needs to. */
const SUMMARY_REFRESH_MS = 10 * 60_000;

/** Incremental SQLite code index at `.teenva/index/code.sqlite`. */
export async function ensureWorkspaceCodeIndex(root: string): Promise<CodeIndexStore> {
	ensureSaveListener();
	if (store && builtFor === root) {
		return store;
	}
	if (building) {
		await building;
		if (store && builtFor === root) {
			return store;
		}
	}
	building = (async () => {
		store?.close();
		void ensureEmbeddingInstall();
		store = CodeIndexStore.openWorkspace(root, editorEmbedder(), { deferNeural: true });
		builtFor = root;
		ignoreSet = await loadWorkspaceIgnore(root);
		await buildIndex(root, store);
		scheduleGitDiffRefresh(root, 250);
		void runEmbedQueue(store).then(() => queueLateVectors(root, store!)).catch(() => undefined);
		onLocalEmbeddingsReady(() => {
			if (store && builtFor === root) {
				void runEmbedQueue(store).then(() => queueLateVectors(root, store!)).catch(() => undefined);
			}
		});
		void finishBuild(root, store);
	})();
	try {
		await building;
	} finally {
		building = undefined;
	}
	if (!store) {
		throw new Error('Code index failed to open');
	}
	return store;
}

/** @deprecated Prefer ensureWorkspaceCodeIndex; kept for older call sites. */
export async function loadWorkspaceSearchIndex(root: string): Promise<{ trustworthy: boolean; chunks: unknown[] }> {
	const index = await ensureWorkspaceCodeIndex(root);
	return { trustworthy: index.fileCount() > 0, chunks: [] };
}

export function workspaceSearchIndexStatus(root: string | undefined): string {
	if (!root || builtFor !== root || !store) {
		return 'Index: empty. Open a folder to build .teenva/index/code.sqlite.';
	}
	const neural = store.vectorStore.count();
	const partial = coverage?.truncated ? ` PARTIAL: ${coverage.found}+ files matched, ${coverage.indexed} indexed (cap ${coverage.cap}; raise teenva.agent.indexFileCap).` : '';
	const revision = lastRevision ? ` At ${lastRevision.slice(0, 8)}.` : '';
	return `Index: ${store.fileCount()} files at ${codeIndexDbPath(root)} (path+symbol+fts+hash+graph+ref+neural; ${neural} vectors).${revision}${partial}`;
}

/** How much of the workspace the last scan covered. Undefined before the first scan. */
export function workspaceIndexCoverage(root: string | undefined): ScanCoverage | undefined {
	return root && builtFor === root ? coverage : undefined;
}

/**
 * Architecture derived from the import graph: module clusters, entrypoints, hub files and circular imports.
 * Uses the live index when it is built; otherwise the summary cached in `.teenva/architecture.json`.
 */
export async function workspaceArchitecture(root: string): Promise<ArchitectureInfo | undefined> {
	await primeSummaryFromCache(root);
	const summary = workspaceArchitectureSummary(root);
	if (store && builtFor === root && store.fileCount() > 0) {
		return { ...store.intel.architecture(), ...(summary ? { summary } : {}) };
	}
	const cached = await readArchitectureCache(root);
	return cached?.architecture ? { ...cached.architecture, ...(summary ? { summary } : {}) } : undefined;
}

/** The backend summary for this workspace, or undefined (signed out, setting off, or none written yet). */
export function workspaceArchitectureSummary(root: string): string | undefined {
	return teenvaRemoteArchitectureSummary() && remoteSummary?.root === root ? remoteSummary.text : undefined;
}

interface ArchitectureCacheFile {
	generatedAt?: string;
	fileCount?: number;
	architecture?: ArchitectureInfo;
	summary?: string;
	summaryHash?: string;
	summaryAt?: string;
}

async function readArchitectureCache(root: string): Promise<ArchitectureCacheFile | undefined> {
	try {
		const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(path.join(root, ARCHITECTURE_CACHE)));
		return JSON.parse(new TextDecoder().decode(bytes)) as ArchitectureCacheFile;
	} catch {
		return undefined;
	}
}

/** After a restart the last summary comes back from `.teenva/architecture.json` without a model call. */
async function primeSummaryFromCache(root: string): Promise<void> {
	if (remoteSummary?.root === root || !teenvaRemoteArchitectureSummary()) {
		return;
	}
	const cached = await readArchitectureCache(root);
	if (cached?.summary) {
		const at = cached.summaryAt ? Date.parse(cached.summaryAt) : 0;
		remoteSummary = { root, text: cached.summary, hash: cached.summaryHash ?? '', checkedAt: Number.isFinite(at) ? at : 0 };
	}
}

async function saveArchitectureCache(root: string, index: CodeIndexStore): Promise<void> {
	if (index.fileCount() === 0) {
		return;
	}
	const architecture = index.intel.architecture();
	const summary = remoteSummary?.root === root ? remoteSummary : undefined;
	const body = JSON.stringify({
		generatedAt: new Date().toISOString(),
		fileCount: architecture.fileCount,
		architecture,
		...(summary ? { summary: summary.text, summaryHash: summary.hash, summaryAt: new Date(summary.checkedAt).toISOString() } : {}),
	});
	try {
		await vscode.workspace.fs.createDirectory(vscode.Uri.file(path.join(root, '.teenva')));
		await vscode.workspace.fs.writeFile(vscode.Uri.file(path.join(root, ARCHITECTURE_CACHE)), new TextEncoder().encode(body));
	} catch {
		// The cache is an optimisation. A read-only workspace just recomputes it.
	}
}

/**
 * Ask the backend for its model-written summary. Signed-out users, an unreachable server or the setting being off
 * leave the local derived summary in place. Rate limited, and never blocks an answer.
 */
export async function refreshArchitectureSummary(root: string, force = false): Promise<boolean> {
	if (summaryInFlight || !teenvaRemoteArchitectureSummary() || !store || builtFor !== root || store.fileCount() === 0) {
		return false;
	}
	await primeSummaryFromCache(root);
	if (!force && remoteSummary?.root === root && Date.now() - remoteSummary.checkedAt < SUMMARY_REFRESH_MS) {
		return false;
	}
	summaryInFlight = true;
	try {
		const result = await fetchArchitectureSummaryRemote(root);
		if (!result || builtFor !== root || !store) {
			return false;
		}
		remoteSummary = { root, text: result.summary, hash: result.hash, checkedAt: Date.now() };
		await saveArchitectureCache(root, store);
		return true;
	} finally {
		summaryInFlight = false;
	}
}

setMirrorSettledListener(root => {
	void refreshArchitectureSummary(root);
});

/** Work that must not delay the first answer: resume a partial mirror and persist the architecture summary. */
async function finishBuild(root: string, index: CodeIndexStore): Promise<void> {
	try {
		await saveArchitectureCache(root, index);
		if (builtFor === root && store === index) {
			const reconciled = await reconcileCodeIndex(root, index);
			if (reconciled.reachable) {
				// Nothing to upload means no flush will run, so ask for the summary after the usual quiet period.
				scheduleSettled(root);
			}
		}
	} catch {
		// Mirror and cache are best effort.
	}
}

/**
 * Local code-index hits to prepend to grep. Uses path, symbol, FTS, hash,
 * import-graph, and ref lanes. Falls back to backend only when the local DB is empty.
 */
export async function hashedQuestionHits(query: string, root: string | undefined): Promise<string | undefined> {
	if (!useCopilotAgentLoop() || !root || !query.trim()) {
		return undefined;
	}
	try {
		const index = await ensureWorkspaceCodeIndex(root);
		const activePaths = activeEditorPaths(root);
		// Signed-in users also get the backend's hits merged in under a latency budget; everyone else gets the local result.
		const result = await queryWithRemoteMerge(root, index, query, 12, () => index.queryAsync(query, 12, { activePaths }), activePaths);
		void recordRetrievalLatency(root, {
			latencyMs: result.latencyMs ?? 0,
			hitCount: result.hits.length,
			fileCount: result.fileCount,
			source: result.source,
			note: result.note,
		});
		if (result.hits.length === 0 && index.fileCount() === 0) {
			const remote = await queryRemoteCodeIndex(root, query);
			if (remote) {
				return remote;
			}
		}
		if (result.hits.length === 0) {
			return undefined;
		}
		const reranked = result.neuralUsed ? undefined : await maybeRemoteRerank(root, query, result.hits);
		const hits = reranked ?? result.hits;
		const note = reranked
			? `${result.note.replace(/\.$/, '')}+remote-rerank.`
			: result.note;
		// The best few hits carry a short snippet of real source. The automatic pre-retrieval block holds the bulk.
		const sources = new SourceLines(root);
		await sources.load(hits.slice(0, 3).map(hit => hit.path)).catch(() => undefined);
		return formatCodeIndexHits(note, hits, {
			snippetFor: hit => hit.lane === 'graph' || hit.lane === 'related'
				? undefined
				: sources.readSpan(hit.path, hit.startLine, Math.min(hit.endLine ?? hit.startLine + 5, hit.startLine + 5)),
		});
	} catch {
		return undefined;
	}
}

export function formatCodeIndexHits(note: string, hits: readonly CodeIndexHit[], options?: HitSnippetOptions): string {
	return formatHitsWithSnippets(note, hits, options);
}

async function queryRemoteCodeIndex(root: string, query: string): Promise<string | undefined> {
	try {
		const { queryCodeIndexRemote } = await import('./codeIndexSync');
		return await queryCodeIndexRemote(root, query);
	} catch {
		return undefined;
	}
}

/**
 * Backend rerank. On by default for a signed-in user, inside the latency budget `teenva.agent.remoteRerankMs`
 * (700 ms; 0 turns it off). Returns undefined (keep the local order) when signed out, slow, failing, or off.
 * Whether it was used and how long it took goes to `.teenva/index/retrieval.jsonl` as a `remote-rerank` line.
 */
export async function maybeRemoteRerank(
	root: string,
	query: string,
	hits: readonly CodeIndexHit[],
): Promise<CodeIndexHit[] | undefined> {
	try {
		const { rerankCodeIndexRemote, takeRemoteStats } = await import('./codeIndexSync');
		const reranked = await rerankCodeIndexRemote(root, query, hits, 12);
		const stats = takeRemoteStats().rerank;
		if (stats && stats.outcome !== 'disabled') {
			void recordRetrievalLatency(root, {
				latencyMs: stats.ms,
				hitCount: (reranked ?? hits).length,
				fileCount: 0,
				source: 'remote-rerank',
				note: stats.outcome,
				remote: { rerank: stats },
			});
		}
		return reranked;
	} catch {
		return undefined;
	}
}

/**
 * Run the local query and the backend query side by side and merge the two (local text wins; server-only hits get
 * their text from the local index). The backend adds only when signed in, the mirror is in sync, and it answers
 * within `teenva.agent.remoteRerankMs`; otherwise the result is exactly the local one. Never throws.
 */
export async function queryWithRemoteMerge(
	root: string,
	index: CodeIndexStore,
	query: string,
	limit: number,
	runLocal: () => ReturnType<CodeIndexStore['queryAsync']>,
	activePaths?: readonly string[],
): Promise<Awaited<ReturnType<CodeIndexStore['queryAsync']>>> {
	let startRemote: Promise<import('./codeIndexSync').RemoteQueryOutcome> | undefined;
	let sync: typeof import('./codeIndexSync') | undefined;
	try {
		sync = await import('./codeIndexSync');
		const queryVector = await index.queryVector(query, 700);
		startRemote = sync.startRemoteQuery(root, query, { limit, activePaths, queryVector, embedder: SCAVENGE_MODEL_ID });
	} catch {
		startRemote = undefined;
	}
	const local = await runLocal();
	if (!sync || !startRemote || local.hits.length === 0 && index.fileCount() === 0) {
		return local;
	}
	try {
		const chunkCache = new Map<string, ReadonlyArray<{ startLine: number; text: string }>>();
		const fillText = (hit: CodeIndexHit): string | undefined => {
			let chunks = chunkCache.get(hit.path);
			if (!chunks) {
				chunks = index.exportFile(hit.path)?.chunks ?? [];
				chunkCache.set(hit.path, chunks);
			}
			return chunks.find(chunk => chunk.startLine === hit.startLine)?.text;
		};
		const merged = await sync.augmentWithRemote(root, query, local.hits, { limit, pending: startRemote, fillText });
		const stats = sync.takeRemoteStats().augment;
		if (stats && stats.outcome !== 'disabled' && stats.outcome !== 'not-synced') {
			void recordRetrievalLatency(root, {
				latencyMs: stats.ms,
				hitCount: merged.hits.length,
				fileCount: local.fileCount,
				source: 'remote-augment',
				note: stats.outcome,
				remote: { augment: stats },
			});
		}
		if (!merged.used) {
			return local;
		}
		return { ...local, hits: merged.hits, note: `${local.note.replace(/\.$/, '')}+remote.`, ...(merged.queryId ? { queryId: merged.queryId } : {}) };
	} catch {
		return local;
	}
}

const INDEXABLE_EXTENSIONS = new Set(SOURCE_EXTENSIONS.split(',').map(ext => `.${ext}`));
const INDEXABLE_NAMES = new Set(SOURCE_NAMES.split(',').filter(name => !name.includes('*')).map(name => name.toLowerCase()));
const ALIAS_SOURCES = new Set(['tsconfig.json', 'jsconfig.json', 'tsconfig.base.json', 'package.json']);

/** Whether a path is one the scan would index. Watcher and git paths arrive unfiltered, so they use the same test. */
function isIndexablePath(relative: string): boolean {
	const base = path.posix.basename(relative).toLowerCase();
	return INDEXABLE_NAMES.has(base)
		|| base.startsWith('dockerfile')
		|| base.endsWith('.dockerfile')
		|| base.startsWith('.env.')
		|| INDEXABLE_EXTENSIONS.has(path.posix.extname(base));
}

function relativeTo(root: string, fsPath: string): string | undefined {
	const relative = path.relative(root, fsPath);
	if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
		return undefined;
	}
	return relative.split(path.sep).join('/');
}

function queueLateVectors(root: string, index: CodeIndexStore): void {
	const results = [];
	for (const filePath of index.listPaths()) {
		const exported = index.exportFile(filePath);
		if (exported?.neuralVectors && exported.neuralVectors.length > 0) {
			results.push(exported);
		}
	}
	if (results.length > 0) {
		queueCodeIndexSync(root, results);
	}
}

/** Index one file's text and queue the result for the backend mirror, or queue its removal when it is not indexable. */
async function indexText(root: string, index: CodeIndexStore, relative: string, text: string): Promise<CodeIndexUpsertResult | undefined> {
	let result: CodeIndexUpsertResult;
	try {
		result = await index.upsertFileAsync(relative, text, Date.now());
	} catch {
		result = index.upsertFile(relative, text, Date.now());
	}
	if (builtFor !== root || store !== index) {
		return undefined;
	}
	indexGeneration++;
	if (result.skipped) {
		queueCodeIndexDelete(root, [relative]);
	} else if (result.changed) {
		queueCodeIndexSync(root, [result]);
	}
	return result;
}

/**
 * After files appear, move or vanish, imports elsewhere may point at a different target. Rebuild aliases when a
 * tsconfig or manifest changed, re-resolve imports from the database, and queue the files whose edges moved.
 */
function refreshGraph(root: string, index: CodeIndexStore, paths: readonly string[]): void {
	if (paths.some(item => ALIAS_SOURCES.has(path.posix.basename(item)))) {
		index.refreshAliases();
	}
	const touched = index.reresolveImports();
	const results: CodeIndexUpsertResult[] = [];
	for (const item of touched.slice(0, 400)) {
		const exported = index.exportFile(item);
		if (exported) {
			results.push(exported);
		}
	}
	if (results.length > 0) {
		queueCodeIndexSync(root, results);
	}
}

function ensureSaveListener(): void {
	if (listening) {
		return;
	}
	listening = true;
	vscode.workspace.onDidSaveTextDocument(document => {
		if (document.uri.scheme !== 'file' || !builtFor || !store) {
			return;
		}
		const root = builtFor;
		const index = store;
		const normalized = relativeTo(root, document.uri.fsPath);
		if (!normalized || shouldExcludePath(normalized, ignoreSet)) {
			return;
		}
		const base = path.posix.basename(normalized).toLowerCase();
		if (base === '.gitignore' || base === '.teenvaignore') {
			void reloadIgnoreAndRefresh(root);
			return;
		}
		void indexText(root, index, normalized, document.getText()).then(result => {
			if (result && builtFor === root && store === index) {
				refreshGraph(root, index, [normalized]);
				announceChange(root, [normalized]);
				void index.backfillNeural(1, normalized).then(() => queueLateVectors(root, index)).catch(() => undefined);
			}
		}).catch(() => undefined);
		scheduleGitDiffRefresh(root);
	});
	registerWatchers();
	vscode.commands.registerCommand('teenva.ai.searchIndexStatus', async () => {
		const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		if (root) {
			await ensureWorkspaceCodeIndex(root);
		}
		void vscode.window.showInformationMessage(workspaceSearchIndexStatus(root));
	});
}

/**
 * Edits the editor never sees as saves: a shell command the agent ran, a branch checkout, a code generator, a file
 * moved in the explorer. Single changes are indexed after a short debounce; a burst, or a change to `.git/HEAD`,
 * triggers one hash-skipping pass over the whole workspace.
 */
function registerWatchers(): void {
	for (const folder of vscode.workspace.workspaceFolders ?? []) {
		const files = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, '**/*'));
		const mark = (uri: vscode.Uri) => {
			if (!builtFor || !store || uri.scheme !== 'file') {
				return;
			}
			const relative = relativeTo(builtFor, uri.fsPath);
			if (!relative || shouldExcludePath(relative, ignoreSet) || !isIndexablePath(relative)) {
				return;
			}
			watchDirty.add(relative);
			if (watchDirty.size > WATCH_BURST_LIMIT) {
				watchBurst = true;
			}
			scheduleWatchFlush();
		};
		files.onDidCreate(mark);
		files.onDidChange(mark);
		files.onDidDelete(mark);
		const head = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, '.git/HEAD'));
		const onHead = () => {
			// A checkout rewrites many files at once. One full pass after HEAD moves is cheaper than a thousand events.
			watchBurst = true;
			scheduleWatchFlush();
		};
		head.onDidChange(onHead);
		head.onDidCreate(onHead);
	}
}

function scheduleWatchFlush(): void {
	if (watchTimer) {
		clearTimeout(watchTimer);
	}
	watchTimer = setTimeout(() => {
		watchTimer = undefined;
		void flushWatch();
	}, WATCH_DEBOUNCE_MS);
}

async function flushWatch(): Promise<void> {
	const root = builtFor;
	const index = store;
	const paths = [...watchDirty];
	const burst = watchBurst;
	watchDirty.clear();
	watchBurst = false;
	if (!root || !index || (paths.length === 0 && !burst)) {
		return;
	}
	if (burst) {
		await buildIndex(root, index);
		if (builtFor === root && store === index) {
			scheduleGitDiffRefresh(root, 250);
			void saveArchitectureCache(root, index);
			announceChange(root, undefined);
		}
		return;
	}
	const removed: string[] = [];
	for (const relative of paths) {
		try {
			const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(path.join(root, relative)));
			if (bytes.byteLength > MAX_FILE_BYTES) {
				index.removeFile(relative);
				removed.push(relative);
				continue;
			}
			await indexText(root, index, relative, new TextDecoder().decode(bytes));
		} catch {
			// Deleted, or renamed away.
			if (index.getContentHash(relative) !== undefined) {
				index.removeFile(relative);
				removed.push(relative);
			}
		}
	}
	if (builtFor !== root || store !== index) {
		return;
	}
	queueCodeIndexDelete(root, removed);
	refreshGraph(root, index, paths);
	announceChange(root, paths);
}

async function buildIndex(root: string, index: CodeIndexStore): Promise<void> {
	const folder = vscode.workspace.workspaceFolders?.find(item => item.uri.fsPath === root) ?? vscode.workspace.workspaceFolders?.[0];
	if (!folder) {
		return;
	}
	const cap = teenvaIndexFileCap();
	// One past the cap shows whether the workspace is bigger than the cap, so a partial scan is never silent.
	const uris = await vscode.workspace.findFiles(new vscode.RelativePattern(folder, SOURCE_GLOBS), EXCLUDE, cap + 1);
	const truncated = uris.length > cap;
	const entries: Array<{ uri: vscode.Uri; relative: string }> = [];
	for (const uri of truncated ? uris.slice(0, cap) : uris) {
		const relative = relativeTo(root, uri.fsPath);
		if (relative && !shouldExcludePath(relative, ignoreSet)) {
			entries.push({ uri, relative });
		}
	}
	coverage = { found: uris.length, indexed: entries.length, cap, truncated };
	announceCoverage(root);
	// Alias loading needs the file list to find nested tsconfig files and workspace packages, and the index may be empty.
	index.refreshAliases(entries.map(entry => entry.relative));

	const kept: string[] = [];
	const changed: CodeIndexUpsertResult[] = [];
	const removed: string[] = [];
	const READ_BATCH = 8;
	for (let offset = 0; offset < entries.length; offset += READ_BATCH) {
		const batch = entries.slice(offset, offset + READ_BATCH);
		const loaded = await Promise.all(batch.map(async entry => {
			try {
				const bytes = await vscode.workspace.fs.readFile(entry.uri);
				return { entry, bytes };
			} catch {
				return { entry, bytes: undefined };
			}
		}));
		for (const { entry, bytes } of loaded) {
			if (!bytes) {
				continue;
			}
			kept.push(entry.relative);
			if (bytes.byteLength > MAX_FILE_BYTES) {
				if (index.getContentHash(entry.relative) !== undefined) {
					index.removeFile(entry.relative);
					removed.push(entry.relative);
				}
				continue;
			}
			try {
				const result = await index.upsertFileAsync(entry.relative, new TextDecoder().decode(bytes));
				if (result.skipped) {
					removed.push(entry.relative);
				} else if (result.changed) {
					changed.push(result);
				}
			} catch {
				continue;
			}
		}
	}
	for (const name of ['.env.example', '.env.sample', '.env.template']) {
		if (kept.includes(name)) {
			continue;
		}
		try {
			const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(path.join(root, name)));
			kept.push(name);
			const result = await index.upsertFileAsync(name, new TextDecoder().decode(bytes));
			if (result.changed) {
				changed.push(result);
			}
		} catch {
			// missing is fine
		}
	}
	const before = index.listPaths();
	index.removeMissing(kept);
	const keep = new Set(kept);
	for (const item of before) {
		if (!keep.has(item)) {
			removed.push(item);
		}
	}
	const moved = index.reresolveImports();
	for (const item of moved.slice(0, 400)) {
		if (!changed.some(result => result.path === item)) {
			const exported = index.exportFile(item);
			if (exported) {
				changed.push(exported);
			}
		}
	}
	queueCodeIndexDelete(root, removed);
	if (changed.length > 0) {
		queueCodeIndexSync(root, changed);
	}
	if (changed.length > 0 || removed.length > 0) {
		indexGeneration++;
	}
}

/** Tell the user, once per workspace and session, that the index is partial. The agent learns it from the repo map. */
function announceCoverage(root: string): void {
	if (!coverage?.truncated || coverageWarnedFor === root) {
		return;
	}
	coverageWarnedFor = root;
	void vscode.window.showWarningMessage(
		`Teenva indexed ${coverage.indexed} files, but this workspace has more (cap ${coverage.cap}). Search may miss files.`,
		'Raise the limit',
	).then(choice => {
		if (choice === 'Raise the limit') {
			void vscode.commands.executeCommand('workbench.action.openSettings', 'teenva.agent.indexFileCap');
		}
	});
}

async function loadWorkspaceIgnore(root: string): Promise<IgnoreSet> {
	const contents: Array<{ path: string; content: string }> = [];
	const folder = vscode.workspace.workspaceFolders?.find(item => item.uri.fsPath === root) ?? vscode.workspace.workspaceFolders?.[0];
	if (folder) {
		const uris = await vscode.workspace.findFiles(
			new vscode.RelativePattern(folder, '**/{.gitignore,.teenvaignore}'),
			EXCLUDE,
			80,
		);
		for (const uri of uris) {
			const relative = path.relative(root, uri.fsPath).split(path.sep).join('/');
			if (relative.startsWith('..')) {
				continue;
			}
			try {
				const bytes = await vscode.workspace.fs.readFile(uri);
				contents.push({ path: relative || path.basename(uri.fsPath), content: new TextDecoder().decode(bytes) });
			} catch {
				continue;
			}
		}
	}
	if (contents.length === 0) {
		for (const name of ['.gitignore', '.teenvaignore']) {
			try {
				const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(path.join(root, name)));
				contents.push({ path: name, content: new TextDecoder().decode(bytes) });
			} catch {
				// optional
			}
		}
	}
	return loadIgnoreFromFiles(contents);
}

async function reloadIgnoreAndRefresh(root: string): Promise<void> {
	ignoreSet = await loadWorkspaceIgnore(root);
	if (store && builtFor === root) {
		await buildIndex(root, store);
	}
}

function scheduleGitDiffRefresh(root: string, delayMs = 4_000): void {
	if (gitTimer) {
		clearTimeout(gitTimer);
	}
	gitTimer = setTimeout(() => {
		gitTimer = undefined;
		void refreshFromGitDiff(root);
	}, delayMs);
}

/** Re-index files touched in the working tree / HEAD diff. */
async function refreshFromGitDiff(root: string): Promise<void> {
	if (!store || builtFor !== root) {
		return;
	}
	const index = store;
	let paths: string[] = [];
	try {
		paths = await gitChangedPaths(root);
	} catch {
		return;
	}
	// What is being edited right now is usually what the question is about: rank it, and its import neighbours, higher.
	index.setModifiedPaths(paths.filter(item => !shouldExcludePath(item, ignoreSet)));
	const changed: CodeIndexUpsertResult[] = [];
	const removed: string[] = [];
	for (const relative of paths.slice(0, 400)) {
		if (shouldExcludePath(relative, ignoreSet) || !isIndexablePath(relative)) {
			continue;
		}
		const uri = vscode.Uri.file(path.join(root, relative));
		try {
			const bytes = await vscode.workspace.fs.readFile(uri);
			if (bytes.byteLength > MAX_FILE_BYTES) {
				continue;
			}
			const result = await index.upsertFileAsync(relative, new TextDecoder().decode(bytes));
			if (result.skipped) {
				removed.push(relative);
			} else if (result.changed) {
				changed.push(result);
			}
		} catch {
			if (index.getContentHash(relative) !== undefined) {
				index.removeFile(relative);
				removed.push(relative);
			}
		}
	}
	queueCodeIndexDelete(root, removed);
	if (changed.length > 0) {
		queueCodeIndexSync(root, changed);
	}
	if (changed.length > 0 || removed.length > 0) {
		indexGeneration++;
	}
	lastRevision = await currentRevision(root);
}

async function gitChangedPaths(root: string): Promise<string[]> {
	const { execFile } = await import('node:child_process');
	const { promisify } = await import('node:util');
	const execFileAsync = promisify(execFile);
	const run = async (args: string[]) => {
		const { stdout } = await execFileAsync('git', args, { cwd: root, maxBuffer: 2_000_000 });
		return stdout
			.split('\n')
			.map(line => line.trim())
			.filter(Boolean)
			.map(line => line.replace(/\\/g, '/'));
	};
	const [diff, untracked] = await Promise.all([
		run(['diff', '--name-only', 'HEAD']).catch(() => run(['diff', '--name-only']).catch(() => [])),
		run(['ls-files', '--others', '--exclude-standard']).catch(() => []),
	]);
	return [...new Set([...diff, ...untracked])];
}
