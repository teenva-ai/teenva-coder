import path from 'node:path';
import type { TeenvaHost } from './types.ts';

/** Larger files are left out of the diff. */
const MAX_FILE_CHARS = 400_000;
/** Most line pairs compared for one file. A larger rewrite is shown as removed and added blocks. */
const MAX_LINE_PAIRS = 4_000_000;
const CONTEXT = 3;

/** What one run changed: remembers each file before its first edit, so a reviewer gets the diff without git. */
export class RunChanges {
	/** Undefined when the file was too large to compare. An empty text when it did not exist. */
	private readonly before = new Map<string, string | undefined>();
	private readonly host: TeenvaHost;

	constructor(host: TeenvaHost) {
		this.host = host;
	}

	async remember(files: readonly string[]): Promise<void> {
		for (const file of files) {
			const full = this.full(file);
			if (!this.before.has(full)) {
				this.before.set(full, await this.current(full));
			}
		}
	}

	/** Every file this run edited with an edit tool. */
	get files(): string[] {
		return [...this.before.keys()];
	}

	/** False when a file changed some other way, for example by a command, or was too large to compare. */
	covers(files: readonly string[]): boolean {
		return files.every(file => this.before.get(this.full(file)) !== undefined);
	}

	/** The changes to all remembered files. Undefined when there is nothing to show. */
	async diff(): Promise<string | undefined> {
		const parts: string[] = [];
		for (const [full, before] of this.before) {
			const after = await this.current(full);
			if (before === undefined || after === undefined || before === after) {
				continue;
			}
			const name = path.relative(this.host.workspaceRoot, full).split(path.sep).join('/');
			parts.push(`--- ${before ? `a/${name}` : '/dev/null'}\n+++ ${after ? `b/${name}` : '/dev/null'}\n${unifiedHunks(before, after)}`);
		}
		return parts.length > 0 ? parts.join('\n') : undefined;
	}

	private full(file: string): string {
		return path.resolve(this.host.workspaceRoot, file);
	}

	private async current(full: string): Promise<string | undefined> {
		try {
			const text = await this.host.readFile(full);
			return text.length > MAX_FILE_CHARS ? undefined : text;
		} catch {
			return '';
		}
	}
}

/** Unified diff hunks between two texts, with 3 lines of context. */
export function unifiedHunks(before: string, after: string): string {
	const rows = lineChanges(splitLines(before), splitLines(after));
	const shown = rows.map(() => false);
	rows.forEach((row, index) => {
		if (row.mark !== ' ') {
			shown.fill(true, Math.max(0, index - CONTEXT), Math.min(rows.length, index + CONTEXT + 1));
		}
	});
	const out: string[] = [];
	let oldLine = 1;
	let newLine = 1;
	for (let i = 0; i < rows.length;) {
		if (!shown[i]) {
			oldLine++;
			newLine++;
			i++;
			continue;
		}
		let end = i;
		while (end < rows.length && shown[end]) {
			end++;
		}
		const hunk = rows.slice(i, end);
		const oldCount = hunk.filter(row => row.mark !== '+').length;
		const newCount = hunk.filter(row => row.mark !== '-').length;
		out.push(`@@ -${oldCount ? oldLine : oldLine - 1},${oldCount} +${newCount ? newLine : newLine - 1},${newCount} @@`, ...hunk.map(row => `${row.mark}${row.text}`));
		oldLine += oldCount;
		newLine += newCount;
		i = end;
	}
	return out.join('\n');
}

interface Row { mark: ' ' | '-' | '+'; text: string }

function splitLines(text: string): string[] {
	const lines = text.split('\n');
	if (lines[lines.length - 1] === '') {
		lines.pop();
	}
	return lines;
}

function lineChanges(a: readonly string[], b: readonly string[]): Row[] {
	let head = 0;
	while (head < a.length && head < b.length && a[head] === b[head]) {
		head++;
	}
	let tail = 0;
	while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) {
		tail++;
	}
	const same = (text: string): Row => ({ mark: ' ', text });
	return [
		...a.slice(0, head).map(same),
		...middleChanges(a.slice(head, a.length - tail), b.slice(head, b.length - tail)),
		...a.slice(a.length - tail).map(same),
	];
}

/** Longest common subsequence of the lines between the equal start and the equal end. */
function middleChanges(a: readonly string[], b: readonly string[]): Row[] {
	const removed = (text: string): Row => ({ mark: '-', text });
	const added = (text: string): Row => ({ mark: '+', text });
	if (a.length === 0 || b.length === 0 || a.length * b.length > MAX_LINE_PAIRS) {
		return [...a.map(removed), ...b.map(added)];
	}
	const width = b.length + 1;
	const common = new Uint32Array((a.length + 1) * width);
	for (let i = a.length - 1; i >= 0; i--) {
		for (let j = b.length - 1; j >= 0; j--) {
			common[i * width + j] = a[i] === b[j] ? common[(i + 1) * width + j + 1] + 1 : Math.max(common[(i + 1) * width + j], common[i * width + j + 1]);
		}
	}
	const rows: Row[] = [];
	let i = 0;
	let j = 0;
	while (i < a.length || j < b.length) {
		if (i < a.length && j < b.length && a[i] === b[j]) {
			rows.push({ mark: ' ', text: a[i] });
			i++;
			j++;
		} else if (i < a.length && (j === b.length || common[(i + 1) * width + j] >= common[i * width + j + 1])) {
			rows.push(removed(a[i++]));
		} else {
			rows.push(added(b[j++]));
		}
	}
	return rows;
}
