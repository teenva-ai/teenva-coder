/**
 * Glob attach (K4b): when a tool result touches a file, append the one or two rules that apply to that file (by glob and
 * language) so the guidance arrives at the moment it is useful. Each rule is attached once per session (the ledger),
 * never for binary, huge or ignored files, and never when the injection mode is `digest-only` or `off`.
 */

import type { KnowledgeService, KnowledgeStack } from './api.ts';
import type { RulesLedger } from './ledger.ts';
import { approxTokens, type KnowledgeBudgets } from './protocol.ts';

export const MAX_ATTACH_FILE_BYTES = 1_000_000;
/** Files looked at per tool result; a search result that lists many files gets nothing. */
export const MAX_ATTACH_FILES = 3;

const BINARY_EXTENSIONS = new Set([
	'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'svgz', 'tiff', 'avif', 'heic',
	'pdf', 'zip', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'jar', 'war', 'whl', 'egg',
	'woff', 'woff2', 'ttf', 'otf', 'eot',
	'mp3', 'mp4', 'wav', 'ogg', 'mov', 'avi', 'webm', 'flac',
	'exe', 'dll', 'so', 'dylib', 'bin', 'o', 'a', 'class', 'pyc', 'pyo', 'wasm', 'node',
	'db', 'sqlite', 'sqlite3', 'parquet', 'onnx', 'pt', 'safetensors', 'gguf', 'npy', 'npz', 'pkl',
	'map', 'lock', 'lockb',
]);

const IGNORED_SEGMENTS = new Set(['node_modules', '.git', 'dist', 'out', 'build', 'target', '.venv', 'venv', '__pycache__', '.next', '.nuxt', 'coverage', '.tox', '.teenva', '.cache', '.idea', '.vscode-test']);

const LOCKFILES = new Set(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'poetry.lock', 'cargo.lock', 'gemfile.lock', 'composer.lock', 'go.sum', 'uv.lock', 'bun.lockb']);

/** Path-level test: false for binary, generated, minified, lock and ignored files. `ignoredDirs` are extra directory names (from `.gitignore`). */
export function attachableFile(relPath: string, ignoredDirs?: ReadonlySet<string>): boolean {
	const normalized = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
	if (!normalized || normalized.startsWith('../') || /^[A-Za-z]:\//.test(normalized) || normalized.startsWith('/')) {
		return false;
	}
	const segments = normalized.split('/');
	const base = segments[segments.length - 1];
	for (const segment of segments.slice(0, -1)) {
		if (IGNORED_SEGMENTS.has(segment) || ignoredDirs?.has(segment)) {
			return false;
		}
	}
	const lower = base.toLowerCase();
	if (LOCKFILES.has(lower) || /\.min\.(?:js|css|mjs)$/.test(lower) || /\.(?:bundle|chunk)\.js$/.test(lower)) {
		return false;
	}
	const dot = lower.lastIndexOf('.');
	return !(dot >= 0 && BINARY_EXTENSIONS.has(lower.slice(dot + 1)));
}

export interface AttachInput {
	service: KnowledgeService;
	ledger: RulesLedger;
	stack: KnowledgeStack;
	budgets: KnowledgeBudgets;
	/** Workspace-relative paths the tool read or changed. */
	files: readonly string[];
	/** Size of a file in bytes when known; a file over `MAX_ATTACH_FILE_BYTES` gets nothing. */
	sizeOf?: (relPath: string) => number | undefined;
	ignoredDirs?: ReadonlySet<string>;
}

/** The text to append to a tool result (starts with a blank line), or an empty string. Records what it shows in the ledger. */
export function attachGuidance(input: AttachInput): string {
	let rulesLeft = input.budgets.attachMaxRules;
	let tokensLeft = input.budgets.attach;
	const parts: string[] = [];
	let looked = 0;
	for (const file of input.files) {
		if (rulesLeft <= 0 || tokensLeft < 40 || looked >= MAX_ATTACH_FILES) {
			break;
		}
		if (!attachableFile(file, input.ignoredDirs)) {
			continue;
		}
		const size = input.sizeOf?.(file);
		if (size !== undefined && size > MAX_ATTACH_FILE_BYTES) {
			continue;
		}
		looked++;
		const header = `Rules for ${file} (Teenva knowledge):`;
		let attach;
		try {
			attach = input.service.forFile(file, input.stack, {
				exclude: input.ledger.shownSet(),
				max: rulesLeft,
				budgetTokens: tokensLeft - approxTokens(header) - 2,
			});
		} catch {
			continue;
		}
		const text = attach.text.trim();
		const fresh = attach.ruleIds.filter(id => !input.ledger.shown(id));
		if (!text || fresh.length === 0) {
			continue;
		}
		// The service honours `max`; whatever it did put into the text counts as shown.
		input.ledger.recordShown(fresh, 'attach');
		parts.push(`${header}\n${text}`);
		rulesLeft -= fresh.length;
		tokensLeft -= approxTokens(header) + approxTokens(text);
	}
	if (parts.length === 0) {
		return '';
	}
	input.ledger.counters.attaches++;
	return `\n\n${parts.join('\n\n')}`;
}
