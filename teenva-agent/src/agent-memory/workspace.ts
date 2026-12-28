import { contentHash, languageOf, type ExtractedSymbol } from '../code-index/extract.ts';
import { shouldExcludePath, type IgnoreSet } from '../code-index/ignore.ts';
import { extractBlocks, type AstBlock, extractWithTreeSitter, grammarForFile } from '../code-index/tree-sitter-ast.ts';
import { redactSecrets } from '../secrets.ts';
import { MemoryGraph } from './graph.ts';
import type { IndexSource } from './index-source.ts';
import { ByteCache, evictInOrder, textBytes } from './limits.ts';
import { MemorySearch } from './search.ts';
import { stored, type MemoryStore } from './store.ts';
import { hashText, splitLines } from './text.ts';
import { buildFileTree, type FileTree } from './tree.ts';

export const MAX_CACHED_FILE_CHARS = 1_000_000;

export interface CachedFile {
	path: string;
	hash: string;
	lines: readonly string[];
	/** The index's own hash of the same content. */
	indexHash: string;
}

export interface WorkspaceHost {
	/** Current text of a workspace file. Unsaved editor text wins. */
	read(path: string): Promise<string | undefined>;
	/** A cheap stamp (size and modified time, or editor version). Equal stamps skip the hash check. */
	stamp?(path: string): Promise<string | undefined>;
	ignore?(): IgnoreSet | undefined;
	/** True for a file whose content may not be shown to the model. */
	hidden?(path: string): Promise<boolean>;
}

interface Structure {
	symbols?: ExtractedSymbol[];
	blocks?: AstBlock[];
}

/** The workspace memory: search, graph and file structure in the database, with a small cache of files in use. */
export class WorkspaceMemory {
	readonly root: string;
	readonly store: MemoryStore | undefined;
	private readonly host: WorkspaceHost;
	private readonly limit: number;
	readonly files: ByteCache<CachedFile & { stamp?: string }>;
	readonly trees: ByteCache<{ hash: string; tree: FileTree }>;
	private source: IndexSource | undefined;
	private searcher: MemorySearch | undefined;
	private linker: MemoryGraph | undefined;

	constructor(root: string, host: WorkspaceHost, limitBytes: number, store?: MemoryStore) {
		this.root = root;
		this.host = host;
		this.limit = limitBytes;
		this.store = store;
		this.files = new ByteCache(Math.floor(limitBytes * 0.5));
		this.trees = new ByteCache(Math.floor(limitBytes * 0.4));
	}

	attach(source: IndexSource): void {
		this.source = source;
		const searcher = new MemorySearch(source, this.store);
		this.searcher = searcher;
		this.linker = new MemoryGraph(source, Math.floor(this.limit * 0.1), this.store, () => searcher.sync());
	}

	get ready(): boolean {
		return this.source !== undefined;
	}

	get index(): IndexSource | undefined {
		return this.source;
	}

	get search(): MemorySearch | undefined {
		return this.searcher;
	}

	get graph(): MemoryGraph | undefined {
		return this.linker;
	}

	get bytes(): number {
		return this.files.bytes + this.trees.bytes + (this.linker?.links.bytes ?? 0) + (this.searcher?.bytes ?? 0);
	}

	excluded(path: string): boolean {
		return shouldExcludePath(path, this.host.ignore?.());
	}

	async hidden(path: string): Promise<boolean> {
		return this.excluded(path) || (this.host.hidden ? await this.host.hidden(path).catch(() => true) : false);
	}

	/** The current content of a file. Cached text is only served when it still matches. */
	async file(path: string): Promise<CachedFile | undefined> {
		if (await this.hidden(path)) {
			this.files.delete(path);
			this.trees.delete(path);
			stored(this.store, db => db.dropStructure(path), undefined);
			return undefined;
		}
		const cached = this.files.get(path);
		const stamp = this.host.stamp ? await this.host.stamp(path).catch(() => undefined) : undefined;
		if (cached && stamp !== undefined && cached.stamp === stamp) {
			return cached;
		}
		const raw = await this.host.read(path).catch(() => undefined);
		if (raw === undefined || raw.length > MAX_CACHED_FILE_CHARS || raw.includes('\0')) {
			this.files.delete(path);
			return undefined;
		}
		const clean = raw.replace(/^\uFEFF/, '');
		const hash = hashText(clean);
		if (cached && cached.hash === hash) {
			cached.stamp = stamp;
			return cached;
		}
		const text = redactSecrets(clean);
		const entry = { path, hash, lines: splitLines(text), indexHash: contentHash(clean), stamp };
		this.files.set(path, entry, textBytes(text) + entry.lines.length * 16);
		if (cached) {
			this.trees.delete(path);
		}
		this.enforce();
		return entry;
	}

	async tree(path: string): Promise<FileTree | undefined> {
		const file = await this.file(path);
		if (!file) {
			return undefined;
		}
		const cached = this.trees.get(path);
		if (cached?.hash === file.hash) {
			return cached.tree;
		}
		const content = file.lines.join('\n');
		let structure = stored(this.store, db => db.structure<Structure>(path, file.hash), undefined);
		if (!structure) {
			structure = await this.parse(file, content);
			if (structure.symbols?.length || structure.blocks?.length) {
				const value = structure;
				stored(this.store, db => db.putStructure(path, file.hash, value), undefined);
			}
		}
		const { symbols, blocks } = structure;
		const tree = buildFileTree(path, file.lines, symbols, blocks);
		// A tree keeps the file's lines alive, so they are counted here too.
		this.trees.set(path, { hash: file.hash, tree }, 256 + (symbols?.length ?? 0) * 300 + (blocks?.length ?? 0) * 200 + textBytes(content) + file.lines.length * 16);
		this.enforce();
		return tree;
	}

	/** A tree from the cache or the stored structure, without waiting. */
	knownTree(path: string, saved: () => { hash: string; lines: readonly string[] } | undefined): FileTree | undefined {
		const cached = this.trees.get(path);
		if (cached) {
			return cached.tree;
		}
		if (!this.store?.open || this.excluded(path)) {
			return undefined;
		}
		const file = this.files.get(path) ?? saved();
		if (!file) {
			return undefined;
		}
		const hash = file.hash;
		const structure = stored(this.store, db => db.structure<Structure>(path, hash), undefined);
		if (!structure && grammarForFile(path, languageOf(path))) {
			return undefined;
		}
		const tree = buildFileTree(path, file.lines, structure?.symbols, structure?.blocks);
		this.trees.set(path, { hash: file.hash, tree }, 256 + textBytes(file.lines.join('\n')) + file.lines.length * 16);
		this.enforce();
		return tree;
	}

	private async parse(file: CachedFile, content: string): Promise<Structure> {
		const path = file.path;
		const language = languageOf(path);
		let symbols = this.safe(() => this.source?.contentHash(path) === file.indexHash ? this.source.outline(path) : undefined);
		let blocks: AstBlock[] | undefined;
		if (grammarForFile(path, language)) {
			try {
				if (!symbols?.length) {
					symbols = (await extractWithTreeSitter(path, content, language))?.symbols;
				}
				blocks = await extractBlocks(path, content, language);
			} catch {
				blocks = undefined;
			}
		}
		return { symbols, blocks };
	}

	/** A file changed on disk or in the editor. */
	changed(path?: string): void {
		if (path) {
			this.files.delete(path);
			this.trees.delete(path);
		} else {
			this.files.clear();
			this.trees.clear();
		}
		this.linker?.invalidate(path);
		this.searcher?.invalidate(path);
	}

	/** Fills the stored search index in the background. */
	async warm(): Promise<void> {
		await this.searcher?.prepare().catch(() => undefined);
	}

	enforce(): void {
		const links = this.linker?.links;
		evictInOrder(this.limit, [
			{ bytes: () => this.files.bytes, trim: target => this.files.trim(target) },
			{ bytes: () => this.trees.bytes, trim: target => this.trees.trim(target) },
			{ bytes: () => links?.bytes ?? 0, trim: target => links?.trim(target) },
			{ bytes: () => this.searcher?.bytes ?? 0, trim: () => this.searcher?.invalidate() },
		]);
	}

	dispose(): void {
		this.linker?.save();
		this.files.clear();
		this.trees.clear();
		this.linker?.links.clear();
		this.source = undefined;
		this.searcher = undefined;
		this.linker = undefined;
		this.store?.close();
	}

	private safe<T>(read: () => T): T | undefined {
		try {
			return read();
		} catch {
			return undefined;
		}
	}
}
