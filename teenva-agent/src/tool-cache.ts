const PREVIEW = 8 * 1024;

/** `call_x__vscode-1/content.txt` and `call_x` name the same result. */
function coreId(id: string): string {
	const trimmed = id.trim().replace(/^['"`]|['"`]$/g, '');
	const parts = trimmed.split(/[\\/]/).filter(Boolean);
	const name = parts.length > 1 && /^content\.(?:txt|json)$/.test(parts.at(-1)!) ? parts.at(-2)! : parts.at(-1) ?? trimmed;
	return name.split('__vscode-')[0];
}

export interface OutputStore {
	get(id: string): string | undefined;
	set(id: string, output: string): void;
	has(id: string): boolean;
}

/** Keeps the full tool output and puts a short preview in the transcript. */
export class ToolResultCache {
	private entries: OutputStore = new Map<string, string>();

	/** Moves the kept output to another store, such as a database. */
	use(store: OutputStore): void {
		if (this.entries instanceof Map) {
			for (const [id, output] of this.entries as Map<string, string>) {
				store.set(id, output);
			}
		}
		this.entries = store;
	}

	preview(id: string, output: string): string {
		if (output.length <= PREVIEW) {
			return output;
		}
		this.entries.set(coreId(id), output);
		const remain = output.length - PREVIEW;
		return `${output.slice(0, PREVIEW)}\n…[cached as ${id}; ${remain} characters remain. Call read_cached_output with this id to read the rest.]`;
	}

	/** Keeps an output that was stored elsewhere, so the same id finds it. */
	store(id: string, output: string): void {
		this.entries.set(coreId(id), output);
	}

	has(id: string): boolean {
		return this.entries.has(coreId(id));
	}

	read(id: string, offset?: number): string {
		const full = this.entries.get(coreId(id));
		if (full === undefined) {
			return `No cached output for ${id}.`;
		}
		const start = offset ?? Math.min(PREVIEW, full.length);
		const slice = full.slice(start, start + PREVIEW);
		const next = start + slice.length;
		if (next >= full.length) {
			return slice;
		}
		return `${slice}\n…[cached as ${id}; offset ${next} of ${full.length}. Call read_cached_output again with that offset.]`;
	}
}
