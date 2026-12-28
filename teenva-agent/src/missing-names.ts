import { isEmptySearch } from './build-dirs.ts';
import { asksForFix } from './work-habits.ts';

/** A request to put right or change something that should already be there. */
const CHANGES = /\b(?:change|update|remove|delete|refactor|simplify|speed up|clean up)\b/i;
const RENAME = /\brenam(?:e|ed|ing)\b/i;
/** camelCase, snake_case or CONSTANT_CASE, any name with `()`, and any name in backticks. Not part of a path, a URL or a file name. */
const NAME = /(?<![\w./\\$-])(?:`([A-Za-z_$][\w$]*)(?:\(\))?`|([A-Za-z_$][\w$]*)\(\)|([a-z][a-z0-9]*[A-Z]\w*|[A-Za-z][A-Za-z0-9]*_\w+))(?![\w/\\-]|\.\w)/g;
/** Error names come from the language or a library, so they are often not in the project. */
const ERROR_NAME = /(?:Error|Exception|Warning)$|^ERR_|^E[A-Z]+$/;
/** The word before a name that does not exist yet. */
const NEW_NAME = /\b(?:add|adding|create|introduce|implement|call it|called|named|new)\s+(?:an?\s+|the\s+)?(?:new\s+)?(?:\w+\s+)?$/i;
const MAX_NAMES = 3;

/** Code names in a fix or change request that should already exist. */
export function namesThatShouldExist(prompt: string): string[] {
	if (RENAME.test(prompt) || !(asksForFix(prompt) || CHANGES.test(prompt))) {
		return [];
	}
	const names = [...prompt.matchAll(NAME)].filter(match => !NEW_NAME.test(prompt.slice(0, match.index)))
		.map(match => (match[1] ?? match[2] ?? match[3])!).filter(name => name.length >= 4 && !ERROR_NAME.test(name));
	return [...new Set(names)].slice(0, MAX_NAMES);
}

const LIMIT_MS = 2_000;

/**
 * What to tell the model about names in the request that no file of the project has. A smaller model otherwise builds the
 * missing thing. Nothing is said when the search did not cover the whole project or takes over two seconds.
 */
export async function missingNamesNote(prompt: string, search: (query: string) => Promise<string>): Promise<string | undefined> {
	const names = namesThatShouldExist(prompt);
	if (names.length === 0) {
		return undefined;
	}
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<string[]>(resolve => { timer = setTimeout(() => resolve([]), LIMIT_MS); });
	const absent = async () => {
		const missing: string[] = [];
		for (const name of names) {
			// A file over the size limit is data or a bundle, not where someone fixes a function by name.
			if (isEmptySearch((await search(name)).replace(/^Not searched: \d+ file.*$/gm, '').trim())) {
				missing.push(name);
			}
		}
		return missing;
	};
	const missing = await Promise.race([absent().catch(() => []), late]);
	clearTimeout(timer);
	if (missing.length === 0) {
		return undefined;
	}
	const list = missing.map(name => `\`${name}\``).join(', ');
	return `Checked: ${list} ${missing.length > 1 ? 'are' : 'is'} not in any file of this project, so the request may rest on a mistake. Do not create it. Look for something with another name that does what the user describes. If you find it, use that and say so. If you do not, change nothing: tell the user that it does not exist and ask what they meant. Only when the user clearly asks for something new does this not apply.`;
}
