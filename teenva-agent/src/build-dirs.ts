/**
 * Which folders hold build output or installed packages, for every language, so searches, listings and checkpoints can leave them out.
 *
 * A name such as `.next` is enough. A name such as `build`, `bin` or `target` is also used for source code, so it needs evidence:
 * the project file of the language beside it, or an entry in `.gitignore`.
 */

import { GENERATED_DIRS } from './code-index/generated.ts';
import { isIgnoredByRules, parseIgnoreText, type IgnoreRule } from './code-index/ignore.ts';

const GENERATED_NAMES = /^cmake-build-|\.egg-info$|\.xcarchive$/;

/** Folder names that are output only in some projects, with the files beside them that show it. */
const NEEDS_EVIDENCE: Readonly<Record<string, RegExp>> = {
	build: /^(?:package\.json|(?:build|settings)\.gradle(?:\.kts)?|CMakeLists\.txt|meson\.build|Makefile|pubspec\.yaml|setup\.(?:py|cfg)|pyproject\.toml)$/,
	out: /^(?:package\.json|tsconfig\.json|CMakeLists\.txt|Makefile|foundry\.toml|.+\.iml)$/,
	target: /^(?:Cargo\.toml|pom\.xml|build\.sbt|project\.clj|dbt_project\.yml)$/,
	bin: /^(?:.+\.(?:cs|fs|vb)proj|\.classpath)$/,
	obj: /^.+\.(?:cs|fs|vb|vcx)proj$/,
	vendor: /^(?:composer\.json|go\.mod|Gemfile)$/,
	coverage: /^(?:package\.json|pyproject\.toml|composer\.json|Gemfile)$/,
	deps: /^(?:mix\.exs|rebar\.config)$/,
	_build: /^(?:mix\.exs|rebar\.config|dune-project|conf\.py)$/,
	Pods: /^Podfile$/,
	Carthage: /^Cartfile$/,
	cache: /^foundry\.toml$/,
	artifacts: /^hardhat\.config\.[cm]?[jt]s$/,
};
/** In these, people also keep source. When the project has a `.gitignore` that does not name the folder, it is source. */
const SOURCE_WHEN_NOT_IGNORED = new Set(['build', 'out', 'target', 'bin']);
/** Files that a tool puts inside a folder it generates: a cache by the CACHEDIR.TAG standard, a Python environment of any name. */
const INSIDE_GENERATED = new Set(['CACHEDIR.TAG', 'pyvenv.cfg']);

/** True when the folder `name` holds build output or packages. `beside` are the names next to it, `relative` is its path from the workspace root. */
export function isGeneratedDir(name: string, relative: string, beside: readonly string[], rules: readonly IgnoreRule[]): boolean {
	if (GENERATED_DIRS.has(name) || GENERATED_NAMES.test(name)) {
		return true;
	}
	const evidence = Object.hasOwn(NEEDS_EVIDENCE, name) ? NEEDS_EVIDENCE[name] : undefined;
	if (!evidence) {
		return false;
	}
	if (isIgnoredByRules(relative, rules) || isIgnoredByRules(`${relative}/x`, rules)) {
		return true;
	}
	return !(SOURCE_WHEN_NOT_IGNORED.has(name) && rules.length > 0) && beside.some(file => evidence.test(file));
}

/** True when the files in a folder show that a tool made it. */
export function hasGeneratedMarker(names: readonly string[]): boolean {
	return names.some(name => INSIDE_GENERATED.has(name));
}

/** The rules of a `.gitignore` in the folder `relative`, added to those of the folders above it. */
export function withIgnoreFile(rules: readonly IgnoreRule[], text: string, relative: string): IgnoreRule[] {
	return [...rules, ...parseIgnoreText(text, relative)];
}

const MAX_NAMED = 6;
const NOTE_START = 'Left out: ';

/** Tells the model what an empty search did not look at, so it does not take that for "it does not exist". Empty when nothing was left out. */
export function leftOutNote(folders: readonly string[]): string {
	const shown = folders.filter(folder => !/(?:^|\/)\.(?:git|hg|svn)$/.test(folder));
	if (shown.length === 0) {
		return '';
	}
	const more = shown.length > MAX_NAMED ? ` and ${shown.length - MAX_NAMED} more` : '';
	return `${NOTE_START}${shown.slice(0, MAX_NAMED).join(', ')}${more} (build output or installed packages). Pass one as path only if you need to look inside.`;
}

/** True for a search result without a match, with or without the note above. */
export function isEmptySearch(output: string): boolean {
	const [first, ...rest] = output.trim().split('\n');
	return /^No matches\.?$/.test(first ?? '') && rest.every(line => line.startsWith(NOTE_START));
}
