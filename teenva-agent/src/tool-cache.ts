const PREVIEW = 8 * 1024;

/** Keeps the full tool output and puts a short preview in the transcript. */
export class ToolResultCache {
	private readonly entries = new Map<string, string>();

	preview(id: string, output: string): string {
		if (output.length <= PREVIEW) {
			return output;
		}
		this.entries.set(id, output);
		const remain = output.length - PREVIEW;
		return `${output.slice(0, PREVIEW)}\n…[cached as ${id}; ${remain} characters remain. Call read_cached_output with this id to read the rest.]`;
	}

	read(id: string, offset?: number): string {
		const full = this.entries.get(id);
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
