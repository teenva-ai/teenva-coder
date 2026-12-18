import path from 'node:path';
import { exportedDeclarations } from './verification.ts';

/**
 * Conventional Commits helper. Pure: it reads diff text and proposes or checks a message. It never runs git.
 * The type is a heuristic from paths and the task summary. The model is expected to correct it, not to trust it.
 */

export const COMMIT_TYPES = ['feat', 'fix', 'docs', 'style', 'refactor', 'perf', 'test', 'build', 'ci', 'chore', 'revert'] as const;
export type CommitType = typeof COMMIT_TYPES[number];

export const HEADER_LIMIT = 72;
const BODY_LINE_LIMIT = 100;
const MAX_BODY_BULLETS = 8;

export interface DiffFile {
	path: string;
	added: number;
	removed: number;
	/** True when a unified diff shows the file created. */
	created: boolean;
	deleted: boolean;
	addedText: string;
	removedText: string;
}

/** Reads `git diff --stat` output or a unified diff. Unknown lines are ignored. */
export function parseDiff(text: string): DiffFile[] {
	if (/^diff --git /m.test(text)) {
		return parseUnified(text);
	}
	return parseStat(text);
}

function parseStat(text: string): DiffFile[] {
	const files: DiffFile[] = [];
	const seen = new Map<string, DiffFile>();
	for (const line of text.split('\n')) {
		const match = /^\s*(.+?)\s+\|\s+(?:(\d+)\s*([+-]*)|Bin\b.*)$/.exec(line);
		if (!match) {
			continue;
		}
		const file = statPath(match[1]!);
		if (!file) {
			continue;
		}
		const count = Number(match[2] ?? 0);
		const marks = match[3] ?? '';
		const plus = (marks.match(/\+/g) ?? []).length;
		const minus = (marks.match(/-/g) ?? []).length;
		const total = plus + minus;
		const added = total > 0 ? Math.round(count * plus / total) : 0;
		const entry = seen.get(file) ?? { path: file, added: 0, removed: 0, created: false, deleted: false, addedText: '', removedText: '' };
		entry.added += added;
		entry.removed += Math.max(0, count - added);
		if (!seen.has(file)) {
			seen.set(file, entry);
			files.push(entry);
		}
	}
	return files;
}

function statPath(raw: string): string | undefined {
	let text = raw.trim();
	const brace = /^(.*)\{(.*) => (.*)\}(.*)$/.exec(text);
	if (brace) {
		text = `${brace[1]}${brace[3]}${brace[4]}`.replace(/\/\//g, '/');
	} else if (text.includes(' => ')) {
		text = text.split(' => ').pop()!.trim();
	}
	text = text.replace(/^\.\.\./, '');
	return text.length > 0 ? text : undefined;
}

function parseUnified(text: string): DiffFile[] {
	const files: DiffFile[] = [];
	let current: DiffFile | undefined;
	const added: string[] = [];
	const removed: string[] = [];
	const flush = (): void => {
		if (current) {
			current.addedText = added.join('\n');
			current.removedText = removed.join('\n');
			files.push(current);
		}
		added.length = 0;
		removed.length = 0;
	};
	for (const line of text.split('\n')) {
		const header = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
		if (header) {
			flush();
			current = { path: header[2]!, added: 0, removed: 0, created: false, deleted: false, addedText: '', removedText: '' };
			continue;
		}
		if (!current) {
			continue;
		}
		if (line.startsWith('new file mode')) {
			current.created = true;
		} else if (line.startsWith('deleted file mode')) {
			current.deleted = true;
		} else if (line.startsWith('+++') || line.startsWith('---')) {
			continue;
		} else if (line.startsWith('+')) {
			current.added++;
			added.push(line.slice(1));
		} else if (line.startsWith('-')) {
			current.removed++;
			removed.push(line.slice(1));
		}
	}
	flush();
	return files;
}

const DOC_FILE = /\.(?:md|mdx|rst|txt|adoc)$/i;
const DOC_DIR = /(?:^|\/)(?:docs?|documentation)\//i;
const TEST_FILE = /(?:^|\/)(?:tests?|__tests__|spec|specs)\/|[._-](?:test|spec)\.[a-z0-9]+$|(?:^|\/)test_[^/]+\.py$|_test\.(?:go|py)$/i;
const CI_FILE = /^(?:\.github\/(?:workflows|actions)\/|\.circleci\/|\.gitlab-ci|jenkinsfile|azure-pipelines|\.buildkite\/)/i;
const BUILD_FILE = /(?:^|\/)(?:package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|tsconfig[^/]*\.json|dockerfile[^/]*|makefile|cmakelists\.txt|pom\.xml|build\.gradle(?:\.kts)?|cargo\.(?:toml|lock)|go\.(?:mod|sum)|pyproject\.toml|setup\.(?:py|cfg)|requirements[^/]*\.txt|webpack[^/]*|vite\.config\.[a-z]+|rollup\.config\.[a-z]+|esbuild[^/]*)$/i;
const CHORE_FILE = /(?:^|\/)(?:\.gitignore|\.gitattributes|\.editorconfig|\.prettier[^/]*|\.eslint[^/]*|\.nvmrc|\.npmrc|license[^/]*|codeowners)$/i;

type Area = 'doc' | 'test' | 'ci' | 'build' | 'chore' | 'source';

function areaOf(file: string): Area {
	if (CI_FILE.test(file)) {
		return 'ci';
	}
	if (TEST_FILE.test(file)) {
		return 'test';
	}
	if (DOC_FILE.test(file) || DOC_DIR.test(file)) {
		return 'doc';
	}
	if (BUILD_FILE.test(file)) {
		return 'build';
	}
	if (CHORE_FILE.test(file)) {
		return 'chore';
	}
	return 'source';
}

const CONTAINER_DIRS = new Set(['packages', 'apps', 'libs', 'extensions', 'services', 'crates', 'modules', 'plugins']);

/** The package or top-level directory every file shares, or undefined. */
export function commitScope(files: readonly string[]): string | undefined {
	let shared: string | undefined;
	for (const file of files) {
		const parts = file.split('/').filter(Boolean);
		if (parts.length < 2) {
			return undefined;
		}
		let scope = parts[0]!;
		if ((CONTAINER_DIRS.has(scope) || scope === 'src') && parts.length > 2) {
			scope = parts[1]!;
		} else if (scope === 'src') {
			return undefined;
		}
		if (shared !== undefined && shared !== scope) {
			return undefined;
		}
		shared = scope;
	}
	const clean = shared?.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
	return clean ? clean : undefined;
}

const SUMMARY_RULES: Array<[CommitType, RegExp]> = [
	['revert', /^\s*revert\b/i],
	['fix', /\b(?:fix(?:e[sd])?|bug|crash|regression|broken|repair|resolve[sd]?|patch(?:ed)?)\b/i],
	['perf', /\b(?:perf(?:ormance)?|faster|speed(?:s|ed)? up|optimi[sz]e[sd]?|latency)\b/i],
	['refactor', /\b(?:refactor(?:ed|ing|s)?|restructur\w*|simplif\w*|clean ?up|rename[sd]?|extract(?:ed)?|dedupe)\b/i],
	['style', /\b(?:format(?:ting)?|whitespace|lint(?:ing)?|prettier|indent\w*)\b/i],
	['feat', /\b(?:add(?:s|ed|ing)?|new|implement(?:s|ed|ing)?|introduc\w+|support(?:s|ed)?|feature|enable[sd]?)\b/i],
];

function typeFromSummary(summary: string | undefined): CommitType | undefined {
	if (!summary) {
		return undefined;
	}
	for (const [type, pattern] of SUMMARY_RULES) {
		if (pattern.test(summary)) {
			return type;
		}
	}
	return undefined;
}

export function inferCommitType(files: readonly DiffFile[], summary?: string): CommitType {
	if (files.length === 0) {
		return typeFromSummary(summary) ?? 'chore';
	}
	const areas = files.map(file => areaOf(file.path));
	const only = (area: Area): boolean => areas.every(item => item === area);
	if (only('ci')) {
		return 'ci';
	}
	if (only('doc')) {
		return 'docs';
	}
	if (only('test')) {
		return 'test';
	}
	if (only('build')) {
		return 'build';
	}
	if (only('chore')) {
		return 'chore';
	}
	const source = files.filter(file => areaOf(file.path) === 'source');
	if (source.length === 0) {
		// Tests, docs and build files mixed: the largest area names the change.
		const rank: Array<[Area, CommitType]> = [['build', 'build'], ['ci', 'ci'], ['test', 'test'], ['doc', 'docs']];
		const found = rank.find(([area]) => areas.includes(area));
		return found ? found[1] : 'chore';
	}
	const fromSummary = typeFromSummary(summary);
	if (fromSummary) {
		return fromSummary;
	}
	const added = source.reduce((sum, file) => sum + file.added, 0);
	const removed = source.reduce((sum, file) => sum + file.removed, 0);
	if (source.some(file => file.created)) {
		return 'feat';
	}
	if (added > removed * 2 && added >= 20) {
		return 'feat';
	}
	if (removed > added * 2 && removed >= 20) {
		return 'refactor';
	}
	return 'fix';
}

/** Exported names the diff removed outright, and names whose signature changed. Needs a unified diff. */
export function exportChanges(files: readonly DiffFile[]): { removed: string[]; changed: string[] } {
	const removed = new Set<string>();
	const changed = new Set<string>();
	for (const file of files) {
		if (areaOf(file.path) !== 'source' || (!file.removedText && !file.deleted)) {
			continue;
		}
		const before = exportedDeclarations(file.removedText);
		const afterDecls = exportedDeclarations(file.addedText);
		const afterNames = new Set(afterDecls.map(item => item.name));
		const afterSignatures = new Set(afterDecls.map(item => item.signature));
		for (const item of before) {
			if (afterSignatures.has(item.signature)) {
				continue;
			}
			(afterNames.has(item.name) ? changed : removed).add(item.name);
		}
	}
	for (const name of removed) {
		changed.delete(name);
	}
	return { removed: [...removed].sort(), changed: [...changed].sort() };
}

const PAST_TO_IMPERATIVE: Array<[RegExp, string]> = [
	[/^(added|adds|adding)\b/i, 'add'],
	[/^(fixed|fixes|fixing)\b/i, 'fix'],
	[/^(updated|updates|updating)\b/i, 'update'],
	[/^(removed|removes|removing)\b/i, 'remove'],
	[/^(changed|changes|changing)\b/i, 'change'],
	[/^(implemented|implements|implementing)\b/i, 'implement'],
	[/^(refactored|refactors|refactoring)\b/i, 'refactor'],
	[/^(renamed|renames|renaming)\b/i, 'rename'],
	[/^(improved|improves|improving)\b/i, 'improve'],
	[/^(created|creates|creating)\b/i, 'create'],
	[/^(moved|moves|moving)\b/i, 'move'],
	[/^(replaced|replaces|replacing)\b/i, 'replace'],
	[/^(made|makes|making)\b/i, 'make'],
	[/^(introduced|introduces|introducing)\b/i, 'introduce'],
	[/^(enabled|enables|enabling)\b/i, 'enable'],
	[/^(resolved|resolves|resolving)\b/i, 'resolve'],
];

/** One line, imperative, lowercase first letter, no trailing period. */
export function toSubject(summary: string): string {
	let text = (summary.split('\n').find(line => line.trim().length > 0) ?? '').trim();
	text = text.replace(/^(?:[-*]\s+|#+\s+)/, '').replace(/^(?:feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(?:\([^)]*\))?!?:\s*/i, '');
	for (const [pattern, verb] of PAST_TO_IMPERATIVE) {
		if (pattern.test(text)) {
			text = text.replace(pattern, verb);
			break;
		}
	}
	text = text.replace(/[.\s]+$/, '').replace(/\s+/g, ' ');
	return text.length > 0 ? text[0]!.toLowerCase() + text.slice(1) : text;
}

function fitSubject(prefix: string, subject: string): string {
	const room = HEADER_LIMIT - prefix.length;
	if (subject.length <= room) {
		return subject;
	}
	const cut = subject.slice(0, room - 1);
	const space = cut.lastIndexOf(' ');
	const trimmed = (space > room / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:-]+$/, '');
	return `${trimmed}…`;
}

function stem(file: string): string {
	return path.posix.basename(file).replace(/(?:\.(?:test|spec))?\.[a-z0-9]+$/i, '').replace(/^test_/, '');
}

function fallbackSubject(type: CommitType, files: readonly DiffFile[], scope: string | undefined): string {
	const one = files.length === 1 ? files[0]! : undefined;
	const name = one ? stem(one.path) : scope ?? `${files.length} files`;
	switch (type) {
		case 'feat':
			return one?.created ? `add ${name}` : `add ${name} support`;
		case 'test':
			return one ? `cover ${name}` : `update tests${scope ? ` for ${scope}` : ''}`;
		case 'docs':
			return one ? `update ${name} docs` : `update docs${scope ? ` for ${scope}` : ''}`;
		case 'ci':
			return 'update ci workflow';
		case 'build':
			return one ? `update ${path.posix.basename(one.path)}` : 'update build configuration';
		case 'refactor':
			return `simplify ${name}`;
		case 'style':
			return `format ${name}`;
		case 'perf':
			return `speed up ${name}`;
		case 'fix':
			return `update ${name}`;
		default:
			return `update ${name}`;
	}
}

export interface ProposedCommit {
	message: string;
	type: CommitType;
	scope?: string;
	breaking: boolean;
	subject: string;
	files: string[];
	notes: string[];
}

function areaLabel(file: string): string {
	const parts = file.split('/');
	if (parts.length <= 1) {
		return '(root)';
	}
	return parts.slice(0, Math.min(2, parts.length - 1)).join('/');
}

function wrapBullet(text: string): string {
	return text.length <= BODY_LINE_LIMIT ? text : `${text.slice(0, BODY_LINE_LIMIT - 1)}…`;
}

/** Proposes a Conventional Commits message from a diff stat or unified diff and an optional task summary. */
export function proposeCommitMessage(input: { diff: string; summary?: string }): ProposedCommit {
	const files = parseDiff(input.diff);
	const notes: string[] = [];
	const paths = files.map(file => file.path);
	const type = inferCommitType(files, input.summary);
	const scopeFiles = files.filter(file => {
		const area = areaOf(file.path);
		return area === 'source' || area === type || files.every(item => areaOf(item.path) !== 'source');
	});
	const scope = commitScope((scopeFiles.length > 0 ? scopeFiles : files).map(file => file.path));
	const changes = exportChanges(files);
	const breaking = changes.removed.length > 0;
	const prefix = `${type}${scope ? `(${scope})` : ''}${breaking ? '!' : ''}: `;
	const fromSummary = input.summary ? toSubject(input.summary) : '';
	const subject = fitSubject(prefix, fromSummary || fallbackSubject(type, files, scope));
	if (files.length === 0) {
		notes.push('The diff had no files. Pass diff_stat output or a unified diff.');
	}
	const lines: string[] = [];
	const areas = new Map<string, DiffFile[]>();
	for (const file of files) {
		const key = areaLabel(file.path);
		areas.set(key, [...(areas.get(key) ?? []), file]);
	}
	if (files.length > 1) {
		for (const [area, group] of [...areas.entries()].slice(0, MAX_BODY_BULLETS)) {
			const added = group.reduce((sum, file) => sum + file.added, 0);
			const removed = group.reduce((sum, file) => sum + file.removed, 0);
			const names = group.slice(0, 3).map(file => path.posix.basename(file.path)).join(', ');
			const more = group.length > 3 ? `, +${group.length - 3} more` : '';
			lines.push(wrapBullet(`- ${area}: ${names}${more} (+${added}/-${removed})`));
		}
		if (areas.size > MAX_BODY_BULLETS) {
			lines.push(`- …and ${areas.size - MAX_BODY_BULLETS} more area(s)`);
		}
	}
	if (changes.changed.length > 0) {
		lines.push(wrapBullet(`- signature changed: ${changes.changed.slice(0, 8).join(', ')}`));
	}
	let message = `${prefix}${subject}`;
	if (lines.length > 0) {
		message += `\n\n${lines.join('\n')}`;
	}
	if (breaking) {
		message += `${lines.length > 0 ? '\n\n' : '\n\n'}BREAKING CHANGE: removed exported ${changes.removed.slice(0, 8).join(', ')}`;
	} else if (!/^diff --git /m.test(input.diff)) {
		notes.push('Breaking changes are detected only from a unified diff, not from a stat.');
	}
	return { message, type, scope, breaking, subject, files: paths, notes };
}

export interface CommitValidation {
	valid: boolean;
	errors: string[];
	type?: string;
	scope?: string;
	breaking?: boolean;
}

const HEADER = /^([^\s(!:]+)(?:\(([^)]*)\))?(!)?(:)?( )?(.*)$/;
const FOOTER = /^(?:BREAKING[ -]CHANGE|[A-Za-z][A-Za-z0-9-]*)(?:: | #)\S/;

/** Checks a message against the Conventional Commits 1.0 rules plus a 72 character header. */
export function validateConventionalCommit(message: string): CommitValidation {
	const errors: string[] = [];
	const text = message.replace(/\r\n/g, '\n').replace(/\s+$/, '');
	if (text.trim().length === 0) {
		return { valid: false, errors: ['message is empty'] };
	}
	if (text.includes('\0')) {
		errors.push('message contains a null byte');
	}
	const lines = text.split('\n');
	const header = lines[0]!;
	const match = HEADER.exec(header);
	let type: string | undefined;
	let scope: string | undefined;
	let breaking = false;
	if (!match || !match[4]) {
		errors.push('header must look like "type(scope)!: subject" with a colon after the type');
	} else {
		type = match[1]!;
		scope = match[2];
		breaking = Boolean(match[3]);
		if (type !== type.toLowerCase()) {
			errors.push(`type "${type}" must be lowercase`);
		}
		if (!(COMMIT_TYPES as readonly string[]).includes(type.toLowerCase())) {
			errors.push(`type "${type}" is not one of: ${COMMIT_TYPES.join(', ')}`);
		}
		if (match[2] !== undefined && match[2].trim().length === 0) {
			errors.push('scope is empty; remove the parentheses or name a scope');
		}
		if (!match[5]) {
			errors.push('a space is required after the colon');
		}
		const subject = match[6]!.trim();
		if (subject.length === 0) {
			errors.push('subject is empty');
		} else {
			if (/^[A-Z]/.test(subject)) {
				errors.push('subject must start with a lowercase letter');
			}
			if (/[.]$/.test(subject)) {
				errors.push('subject must not end with a period');
			}
		}
	}
	if (header.length > HEADER_LIMIT) {
		errors.push(`header is ${header.length} characters; the limit is ${HEADER_LIMIT}`);
	}
	if (lines.length > 1 && lines[1]!.trim().length > 0) {
		errors.push('a blank line must separate the header from the body');
	}
	const rest = lines.slice(2).join('\n');
	const paragraphs = rest.split(/\n\s*\n/).map(item => item.trim()).filter(Boolean);
	let footerLines: string[] = [];
	const last = paragraphs[paragraphs.length - 1];
	if (last) {
		const candidate = last.split('\n');
		if (FOOTER.test(candidate[0]!)) {
			footerLines = candidate;
		}
	}
	for (const line of footerLines) {
		const breakingFooter = /^BREAKING[ -]CHANGE(?::|\s)/.exec(line);
		if (breakingFooter) {
			breaking = true;
			if (!/^BREAKING[ -]CHANGE: \S/.test(line)) {
				errors.push('BREAKING CHANGE footer must be "BREAKING CHANGE: <description>"');
			}
		}
	}
	if (/^breaking change:/m.test(rest) && !/^BREAKING[ -]CHANGE: /m.test(rest)) {
		errors.push('BREAKING CHANGE must be uppercase');
	}
	const long = lines.slice(2).find(line => line.length > BODY_LINE_LIMIT && !/^\s*https?:\/\//.test(line));
	if (long) {
		errors.push(`body lines must be ${BODY_LINE_LIMIT} characters or fewer`);
	}
	return { valid: errors.length === 0, errors, type, scope, breaking };
}
