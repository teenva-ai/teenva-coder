/**
 * A short prose summary of the architecture. Two sources:
 * - `local`: written here from the import graph, with no model and no network. Always available.
 * - `server`: written by the Teenva backend's model and cached there. Better prose, only for signed-in users.
 */

/** The parts of the architecture the prose is written from. Satisfied by `ArchitectureInfo` and `GraphArchitecture`. */
export interface ArchitectureFacts {
	modules: ReadonlyArray<{ name: string; fileCount: number }>;
	moduleEdges: ReadonlyArray<{ from: string; to: string; count: number }>;
	layers?: readonly string[];
	entrypoints: readonly string[];
	hubs: ReadonlyArray<{ path: string; importers: number }>;
	cycles: ReadonlyArray<readonly string[]>;
}

export type ArchitectureSummarySource = 'server' | 'local';

export const MAX_SUMMARY_CHARS = 1_200;

function list(items: readonly string[], max: number): string {
	const shown = items.slice(0, max);
	const more = items.length - shown.length;
	return `${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/** Deterministic prose from the facts. Returns an empty string when there is nothing to say. */
export function localArchitectureSummary(facts: ArchitectureFacts): string {
	const modules = facts.modules.filter(module => module.name !== '(root)');
	if (modules.length === 0) {
		return '';
	}
	const sentences: string[] = [];
	const biggest = [...modules].sort((a, b) => b.fileCount - a.fileCount || a.name.localeCompare(b.name)).slice(0, 4);
	sentences.push(`The code is split into ${modules.length} module${modules.length === 1 ? '' : 's'}; the largest ${biggest.length === 1 ? 'is' : 'are'} ${list(biggest.map(module => `${module.name} (${module.fileCount} files)`), 4)}.`);
	if (facts.layers && facts.layers.length > 1) {
		const layers = facts.layers.filter(layer => layer !== '(root)');
		if (layers.length > 1) {
			sentences.push(`Dependencies run one way: ${layers[0]} sits on top and depends on the modules below, down to ${layers[layers.length - 1]}, which depends on none of them.`);
		}
	} else if (facts.moduleEdges.length > 0) {
		const strongest = [...facts.moduleEdges].sort((a, b) => b.count - a.count).slice(0, 3);
		sentences.push(`The heaviest cross-module imports are ${list(strongest.map(edge => `${edge.from} to ${edge.to} (${edge.count})`), 3)}.`);
	}
	if (facts.entrypoints.length > 0) {
		sentences.push(`Execution starts at ${list(facts.entrypoints, 4)}.`);
	}
	if (facts.hubs.length > 0) {
		sentences.push(`The most depended-on files are ${list(facts.hubs.map(hub => `${hub.path} (${hub.importers} importers)`), 3)}, so changes there ripple widely.`);
	}
	if (facts.cycles.length > 0) {
		sentences.push(`There ${facts.cycles.length === 1 ? 'is 1 circular import' : `are ${facts.cycles.length} circular imports`}, for example ${facts.cycles[0].slice(0, 4).join(' -> ')}.`);
	} else {
		sentences.push('There are no circular imports.');
	}
	return sentences.join(' ').slice(0, MAX_SUMMARY_CHARS);
}

export interface ArchitectureSummary {
	text: string;
	source: ArchitectureSummarySource;
}

/** The server's summary when there is one, else the local prose. Empty text when there is no graph. */
export function pickArchitectureSummary(facts: ArchitectureFacts, serverSummary?: string): ArchitectureSummary {
	const server = serverSummary?.trim();
	if (server) {
		return { text: server.slice(0, MAX_SUMMARY_CHARS), source: 'server' };
	}
	return { text: localArchitectureSummary(facts), source: 'local' };
}

export interface RemoteArchitectureSummary {
	summary: string;
	/** `generated` (just written), `cached` (unchanged repository) or `stale` (an older text; the repository changed). */
	status: 'generated' | 'cached' | 'stale';
	hash: string;
}

/** Read the backend's architecture reply. Undefined when it has no usable summary (not requested, model failed). */
export function parseArchitectureSummary(text: string): RemoteArchitectureSummary | undefined {
	try {
		const parsed = JSON.parse(text) as { summary?: unknown; summary_status?: unknown; summary_hash?: unknown };
		const status = parsed.summary_status;
		if (typeof parsed.summary !== 'string' || !parsed.summary.trim() || (status !== 'generated' && status !== 'cached' && status !== 'stale')) {
			return undefined;
		}
		return { summary: parsed.summary.trim().slice(0, MAX_SUMMARY_CHARS), status, hash: typeof parsed.summary_hash === 'string' ? parsed.summary_hash : '' };
	} catch {
		return undefined;
	}
}
