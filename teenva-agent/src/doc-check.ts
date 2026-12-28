/** A new option that the README does not mention: the most common part of a feature that is left out. Asked at most once per turn. */
import path from 'node:path';
import type { EditRecord } from './rename-check.ts';

const CODE = /\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kt|cs|php|swift|sh)$/i;
const TEST = /(?:^|\/)(?:tests?|__tests__|spec|fixtures)\/|\.(?:test|spec)\.\w+$|_test\.\w+$|(?:^|\/)test_[^/]*$/i;
/** `argv.includes('--json')`, `readFlag(argv, '--json')`, `add_argument('--json')`, `case '--json'`, `arg === '--json'`. An option that is only passed on to another program does not match. */
const PARSED = /(?:\b(?:includes|indexOf|has|get|startsWith|add_argument|case)|\w*(?:flag|option|arg)\w*|[=!]==?)\s*\(?[^'"`\n(]{0,30}['"`](--[a-z][\w-]+)=?['"`]/gi;
/** `[--json]` in a usage line. */
const USAGE = /\[(--[a-z][\w-]+)/g;
const ENVIRONMENT = /\b(?:env\.|environ(?:\.get)?\s*[[(]\s*['"]|getenv\s*\(\s*['"]|env\[['"])([A-Z][A-Z0-9_]{3,})\b/g;
/** Set by the system, not by the user of this program. */
const SYSTEM = /^(?:HOME|PATH|PWD|USER|SHELL|TERM|LANG|TMPDIR|TEMP|DEBUG|HOSTNAME|NODE_ENV|PYTHONPATH|NO_COLOR|FORCE_COLOR|COLORTERM|APPDATA|USERPROFILE)$/;
const MAX_NAMES = 5;

function optionsIn(text: string): Set<string> {
	return new Set([PARSED, USAGE, ENVIRONMENT].flatMap(pattern => [...text.matchAll(pattern)].map(match => match[1])).filter(name => !SYSTEM.test(name)));
}

/** Command-line options and environment variables that these edits added to the program. */
export function addedOptions(edits: readonly EditRecord[]): string[] {
	const code = edits.filter(edit => edit.path !== undefined && CODE.test(edit.path) && !TEST.test(edit.path.split(path.sep).join('/')));
	// Any mention counts here: a help text that is rewritten already named its options.
	const before = new Set(code.flatMap(edit => edit.before.match(/(?<![\w-])--[a-z][\w-]+|\b[A-Z][A-Z0-9_]{3,}\b/gi) ?? []));
	return [...new Set(code.flatMap(edit => [...optionsIn(edit.after)]))].filter(name => !before.has(name));
}

export interface DocFiles {
	/** Names in the top folder of the project. */
	topFiles(): Promise<readonly string[]>;
	read(file: string): Promise<string>;
}

export class DocCheck {
	private asked = false;

	/** What to ask before the finish, or undefined. `changed` are the changed files, relative to the project. */
	async finishNudge(edits: readonly EditRecord[], changed: readonly string[], files: DocFiles): Promise<string | undefined> {
		const added = this.asked ? [] : addedOptions(edits);
		if (added.length === 0) {
			return undefined;
		}
		const readme = (await files.topFiles()).find(name => /^readme(?:\.(?:md|mdx|rst|txt|adoc))?$/i.test(name));
		if (!readme) {
			return undefined;
		}
		const docs = [readme, ...changed.filter(file => /\.(?:md|mdx|rst|adoc)$/i.test(file) && file !== readme)];
		const text = (await Promise.all(docs.map(file => files.read(file).catch(() => '')))).join('\n');
		const missing = added.filter(name => !new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(text));
		if (missing.length === 0) {
			return undefined;
		}
		this.asked = true;
		const names = missing.slice(0, MAX_NAMES).map(name => `\`${name}\``).join(', ');
		return `Before you finish: you added ${names}, but \`${readme}\` does not mention ${missing.length === 1 ? 'it' : 'them'}. Read the README and add one to three lines where it describes how the program is used, in its own style. If it has no such place, add a short section. Change nothing else in it. Leave it out only when ${missing.length === 1 ? 'this is' : 'these are'} internal and no user will ever set ${missing.length === 1 ? 'it' : 'them'}.`;
	}
}
