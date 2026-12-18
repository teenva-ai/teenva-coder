/**
 * A small bounded map of script text the model wrote in this session, keyed by absolute path. The
 * boundary guard reads it when the model runs the script, next to whatever is on disk at that moment.
 */
export interface ScriptStore {
	get(absolute: string): string | undefined;
	set(absolute: string, content: string): void;
}

export class ScriptRegistry implements ScriptStore {
	private readonly entries = new Map<string, string>();
	private readonly maxEntries: number;
	private readonly maxChars: number;

	constructor(maxEntries = 64, maxChars = 200_000) {
		this.maxEntries = maxEntries;
		this.maxChars = maxChars;
	}

	get(absolute: string): string | undefined {
		return this.entries.get(absolute);
	}

	set(absolute: string, content: string): void {
		this.entries.delete(absolute);
		this.entries.set(absolute, content.length > this.maxChars ? content.slice(0, this.maxChars) : content);
		while (this.entries.size > this.maxEntries) {
			const oldest = this.entries.keys().next().value as string;
			this.entries.delete(oldest);
		}
	}

	get size(): number {
		return this.entries.size;
	}

	clear(): void {
		this.entries.clear();
	}
}

/** The registry the editor shares between the loop policy (file tools) and the terminal guard. */
export const sessionScripts = new ScriptRegistry();
