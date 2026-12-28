import { textBytes } from './limits.ts';
import { stored, type MemoryStore } from './store.ts';
import { covers, mergeRanges, type LineRange } from './text.ts';

export interface ReadEntry {
	path: string;
	ranges: LineRange[];
	hash: string;
	step: number;
	/** The tool result that holds these lines. Undefined for lines shown in the working-code block. */
	callId?: string;
	focused: boolean;
	/** True once the result was cleared from the prompt. */
	cleared?: boolean;
}

export type RepeatKind = 'new' | 'in-context' | 'cleared' | 'changed' | 'again' | 'stop';

export interface RepeatVerdict {
	kind: RepeatKind;
	/** How often this unchanged file was read in this turn. */
	count: number;
	shown: LineRange[];
	previous?: ReadEntry;
}

const MAX_ENTRIES = 400;

/** Which lines of which files the model was shown. */
export class ReadLog {
	private entries: ReadEntry[] = [];
	private visible: Set<string> | undefined;
	private turnStart = 0;
	/** Content at the last read of each file, to show only what changed. */
	private readonly snapshots = new Map<string, { hash: string; lines: readonly string[] }>();
	private disk: { store: MemoryStore; session: string } | undefined;

	/** Keeps earlier file content in the database. */
	persist(store: MemoryStore, session: string): void {
		this.disk = { store, session };
		for (const [path, snapshot] of this.snapshots) {
			stored(store, db => db.putSnapshot(session, path, snapshot.hash, snapshot.lines), undefined);
		}
		this.snapshots.clear();
	}

	restore(entries: unknown): void {
		if (Array.isArray(entries) && this.entries.length === 0) {
			this.entries = (entries as ReadEntry[]).filter(entry => typeof entry?.path === 'string' && Array.isArray(entry.ranges) && entry.callId !== undefined).slice(-MAX_ENTRIES);
		}
	}

	beginTurn(step: number): void {
		this.turnStart = step;
	}

	add(entry: ReadEntry, lines?: readonly string[]): void {
		this.entries.push({ ...entry, ranges: mergeRanges(entry.ranges) });
		if (entry.callId !== undefined) {
			this.visible?.add(entry.callId);
		}
		if (this.entries.length > MAX_ENTRIES) {
			this.entries.shift();
		}
		if (lines && this.disk && stored(this.disk.store, db => { db.putSnapshot(this.disk!.session, entry.path, entry.hash, lines); return true; }, false)) {
			return;
		}
		if (lines) {
			this.snapshots.delete(entry.path);
			this.snapshots.set(entry.path, { hash: entry.hash, lines });
			while (this.snapshots.size > 8) {
				this.snapshots.delete(this.snapshots.keys().next().value as string);
			}
		}
	}

	/** The tool results that are in the prompt now. */
	setVisible(ids: Iterable<string>): void {
		this.visible = new Set(ids);
	}

	clear(callId: string): void {
		for (const entry of this.entries) {
			if (entry.callId === callId) {
				entry.cleared = true;
			}
		}
	}

	/** Forgets the lines of an earlier working-code block. */
	dropWorkingCode(path?: string, ranges?: readonly LineRange[]): void {
		const key = ranges ? JSON.stringify(mergeRanges(ranges)) : '';
		this.entries = this.entries.filter(entry => entry.callId !== undefined || (path !== undefined && (entry.path !== path || JSON.stringify(entry.ranges) !== key)));
	}

	inContext(entry: ReadEntry): boolean {
		if (entry.cleared) {
			return false;
		}
		return entry.callId === undefined || !this.visible || this.visible.has(entry.callId);
	}

	of(path: string): ReadEntry[] {
		return this.entries.filter(entry => entry.path === path);
	}

	byCall(callId: string): ReadEntry | undefined {
		return this.entries.find(entry => entry.callId === callId);
	}

	/** Lines of this version of the file that the model has in its prompt. */
	visibleRanges(path: string, hash: string): LineRange[] {
		return mergeRanges(this.of(path).filter(entry => entry.hash === hash && this.inContext(entry)).flatMap(entry => entry.ranges));
	}

	shows(path: string, hash: string, range: LineRange): boolean {
		return covers(this.visibleRanges(path, hash), range);
	}

	snapshot(path: string): { hash: string; lines: readonly string[] } | undefined {
		return this.snapshots.get(path) ?? (this.disk ? stored(this.disk.store, db => db.snapshot(this.disk!.session, path), undefined) : undefined);
	}

	verdict(path: string, hash: string, wanted: LineRange, step: number): RepeatVerdict {
		const all = this.of(path).filter(entry => entry.callId !== undefined);
		const previous = all.at(-1);
		if (!previous) {
			const shown = this.visibleRanges(path, hash);
			return { kind: shown.length > 0 && covers(shown, wanted) ? 'in-context' : 'new', count: 0, shown };
		}
		if (previous.hash !== hash) {
			return { kind: 'changed', count: 0, shown: [], previous };
		}
		const same = all.filter(entry => entry.hash === hash && entry.step >= this.turnStart);
		const count = same.length;
		const shown = this.visibleRanges(path, hash);
		if (count === 0) {
			return { kind: shown.length > 0 && covers(shown, wanted) ? 'in-context' : 'new', count, shown, previous };
		}
		if (count >= 2) {
			return { kind: 'stop', count, shown, previous };
		}
		const last = same.at(-1)!;
		if (!this.inContext(last)) {
			return { kind: 'cleared', count, shown, previous: last };
		}
		if (last.focused && step - last.step <= 2 && !covers(shown, wanted)) {
			return { kind: 'again', count, shown, previous: last };
		}
		return { kind: covers(shown, wanted) ? 'in-context' : 'new', count, shown, previous: last };
	}

	recentPaths(limit = 8): string[] {
		const out: string[] = [];
		for (let index = this.entries.length - 1; index >= 0 && out.length < limit; index--) {
			const path = this.entries[index].path;
			if (!out.includes(path)) {
				out.push(path);
			}
		}
		return out;
	}

	get all(): readonly ReadEntry[] {
		return this.entries;
	}

	get bytes(): number {
		let total = this.entries.length * 200;
		for (const snapshot of this.snapshots.values()) {
			total += snapshot.lines.reduce((sum, line) => sum + textBytes(line), 0);
		}
		return total;
	}

	/** Drops old snapshots and old reads. */
	trim(): void {
		this.snapshots.clear();
		this.entries = this.entries.filter(entry => entry.step >= this.turnStart || this.inContext(entry)).slice(-100);
	}
}
