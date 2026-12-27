import { open, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { SCAN_SKIP_DIRS, type EditRecord } from './rename-check.ts';
import { asksForFix } from './work-habits.ts';

/**
 * Two checks for a request to fix something. Advice in the prompt was often skipped, so these run at fixed moments:
 *
 * - The request is about a timeout and the project has log files: name them at the start, and ask once before the
 *   finish when none of them was opened. The code rarely shows why the time ran out, the log does.
 * - Any other fix that changed logic: ask once before the finish to run the cases next to the reported one.
 *
 * Each question is asked at most once per turn, so nothing can loop.
 */

const TIMES_OUT = /\btim(?:es|ed|ing)[ -]?out\b|\btime out\b/i;
const TIMEOUT_NOUN = /\btime-?outs?\b/i;
const PROBLEM = /\b(?:fix\w*|error\w*|fail\w*|wrong|problem\w*|issue\w*|bugs?|broken|why|gets?|getting|hits?|hitting|runs? into|ends? (?:in|with))\b/i;
/** The request is to build, rename or explain something, so there is no failure to look up. */
const NO_FAILURE = /^(?:add|create|write|implement|build an?|explain|document|rename|introduce|support|make .{0,40}configurable)\b|\brenam(?:e|ed|ing)\b/i;
const POLITE = /^\s*(?:(?:hi|hey|hello|please|can you|could you|would you|i(?:'d| would) like (?:you )?to|i (?:want|need) (?:you )?to|we (?:want|need) to|we'd like to)[\s,!]*)+/i;

/** True when something runs out of time and the user wants that solved. */
export function isTimeoutReport(prompt: string): boolean {
	if (NO_FAILURE.test(prompt.replace(POLITE, ''))) {
		return false;
	}
	return TIMES_OUT.test(prompt) || (TIMEOUT_NOUN.test(prompt) && PROBLEM.test(prompt));
}

const LOG_FILE = /\.log(?:[.-]\d[\w.-]*)?$/i;
const LOG_FOLDER = /(?:^|\/)logs?\//i;
const LOG_FOLDER_FILE = /\.(?:txt|out|err|jsonl)$/i;
const MAX_LOGS = 8;
const MAX_WALK_MS = 2_000;

export function isLogFile(file: string): boolean {
	const name = file.split(path.sep).join('/');
	return LOG_FILE.test(name) || (LOG_FOLDER.test(name) && LOG_FOLDER_FILE.test(name));
}

/** Names that could hold the output of a run without saying so: `compose.out`, `stdout.3`, `case-88.txt`, or no extension at all. */
const MAY_HOLD_OUTPUT = /(?:^|\/)[^./]+$|\.(?:txt|out|err|trace|jsonl|ndjson|md|\d{1,3})$/i;
/** A line that starts with a time of day, with or without a date, also as the first field of a JSON line. */
const TIMED_LINE = /^[\s[({"']*(?:\w{1,12}"\s*:\s*")?(?:\d{4}[-/]\d\d[-/]\d\d[T ]|[A-Z][a-z]{2} +\d{1,2} )?\d{1,2}:\d\d:\d\d/;
const MIN_TIMED_LINES = 3;
const SNIFF_CHARS = 6_000;
const MAX_SNIFFED = 200;

/** True when the start of a file reads like a log: most of its lines begin with a time. */
export function looksLikeLog(text: string): boolean {
	const lines = text.slice(0, SNIFF_CHARS).split('\n').filter(line => line.trim());
	const timed = lines.filter(line => TIMED_LINE.test(line)).length;
	return timed >= MIN_TIMED_LINES && timed * 2 >= lines.length;
}

/** The files that are logs by name, or by content when the name does not tell. `read` returns at least the start of a file. */
export async function pickLogFiles(files: readonly string[], read: (file: string) => Promise<string>): Promise<string[]> {
	const picked: string[] = [];
	let sniffed = 0;
	for (const file of files) {
		if (isLogFile(file)) {
			picked.push(file);
		} else if (MAY_HOLD_OUTPUT.test(file) && sniffed++ < MAX_SNIFFED && looksLikeLog(await read(file).catch(() => ''))) {
			picked.push(file);
		}
	}
	return picked;
}

async function readStart(file: string): Promise<string> {
	const handle = await open(file, 'r');
	try {
		const { buffer, bytesRead } = await handle.read(Buffer.alloc(SNIFF_CHARS), 0, SNIFF_CHARS, 0);
		return buffer.toString('utf8', 0, bytesRead);
	} finally {
		await handle.close();
	}
}

/** The log files under a folder, last written first. Stops after two seconds, so a very large workspace costs little. */
export async function findLogFiles(root: string): Promise<string[]> {
	const deadline = Date.now() + MAX_WALK_MS;
	const found: Array<{ file: string; at: number }> = [];
	let sniffed = 0;
	const isLog = async (file: string, full: string) => isLogFile(file)
		|| (MAY_HOLD_OUTPUT.test(file) && sniffed++ < MAX_SNIFFED && looksLikeLog(await readStart(full).catch(() => '')));
	const folders = [root];
	while (folders.length > 0 && Date.now() < deadline) {
		const folder = folders.shift()!;
		for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
			const full = path.join(folder, entry.name);
			if (entry.isDirectory()) {
				if (!SCAN_SKIP_DIRS.has(entry.name)) {
					folders.push(full);
				}
			} else if (entry.isFile() && await isLog(path.relative(root, full).split(path.sep).join('/'), full)) {
				found.push({ file: path.relative(root, full).split(path.sep).join('/'), at: (await stat(full).catch(() => undefined))?.mtimeMs ?? 0 });
			}
		}
	}
	return found.sort((a, b) => b.at - a.at).map(item => item.file);
}

const CODE_FILE = /\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kt|cs|php|swift|scala|dart|lua|c|cc|cpp|h|hpp|vue|svelte)$/i;
const TEST_FILE = /(?:^|\/)(?:tests?|__tests__|spec)\/|\.(?:test|spec)\.\w+$|_test\.\w+$|(?:^|\/)test_[^/]*$/i;
/** A condition, a loop, a position or a range: where the case next to the reported one goes wrong. */
const LOGIC = /[<>]=?|[=!]==?|%|\b(?:if|elif|for|while|some|every|find\w*|filter|slice|splice|sort\w*|reduce|min|max|range|len|length|size|index\w*|count)\b|\[[^\]\n]*[-+\d][^\]\n]*\]/;

function changesLogic(edits: readonly EditRecord[]): boolean {
	return edits.some(edit => {
		const before = new Set(edit.before.split('\n').map(line => line.trim()));
		return CODE_FILE.test(edit.path ?? '.ts') && !TEST_FILE.test(edit.path ?? '')
			&& edit.after.split('\n').some(line => !before.has(line.trim()) && LOGIC.test(line.replace(/=>/g, ' ')));
	});
}

const SMALL_FIX_LINES = 3;

/** A few changed lines in one code file. Edits that are not known count as large. */
function isSmallFix(edits: readonly EditRecord[]): boolean {
	const code = edits.filter(edit => CODE_FILE.test(edit.path ?? '.ts') && !TEST_FILE.test(edit.path ?? ''));
	const changed = code.reduce((sum, edit) => {
		const before = edit.before.split('\n').map(line => line.trim()).filter(Boolean);
		const after = edit.after.split('\n').map(line => line.trim()).filter(Boolean);
		return sum + Math.max(after.filter(line => !before.includes(line)).length, before.filter(line => !after.includes(line)).length);
	}, 0);
	return code.length > 0 && new Set(code.map(edit => edit.path)).size === 1 && changed <= SMALL_FIX_LINES;
}

export const NEARBY_CASES = `Before you finish: a fix often gets the reported case right and a case next to it wrong. Run the code you fixed on the cases below, all in one short script. Leave out a case only when it cannot happen here.
- the exact call from the request
- nothing there at all
- only one item in total: ask for it, and also just before it and just after it, in the same place as the item (the same day, row or list)
- the first item and the last item
- two equal values, and the item that is itself the current one or the limit
- past the end and all the way round, back to where it started
Give every item its own value. When two items share a value, the wrong one looks right.
For each case, write down the expected result before you look at the output, and next to it the words from the request or from a comment in the code that it follows from. Do not take it from what the code does now. If a result differs, fix the code and run the tests again. Then finish.`;

export class FixChecks {
	private readonly timeout: boolean;
	private readonly fix: boolean;
	private logs: readonly string[] = [];
	private logSeen = false;
	private logAsked = false;
	private casesAsked = false;

	constructor(prompt: string) {
		this.timeout = isTimeoutReport(prompt);
		this.fix = !this.timeout && asksForFix(prompt) && !TIMEOUT_NOUN.test(prompt);
	}

	/** Log files matter for this request, so it is worth looking for them. */
	get wantsLogs(): boolean {
		return this.timeout;
	}

	/** Takes the project's log files (`findLogFiles` or `pickLogFiles`), relative to its root, and returns what to tell the model about them. */
	startNote(logFiles: readonly string[]): string | undefined {
		if (!this.timeout) {
			return undefined;
		}
		this.logs = [...logFiles];
		return this.logs.length === 0 ? undefined : `This project has log files:\n${this.logList()}\nThey show what happened before the time ran out. Read the part around the timeout before you edit any code, and take the cause from there. In a long log, search for the time or for "timed out" first.`;
	}

	/** One tool call that worked. */
	noteTool(input: unknown, output: string): void {
		if (this.logs.length === 0 || this.logSeen) {
			return;
		}
		const asked = typeof input === 'string' ? input : JSON.stringify(input ?? '');
		this.logSeen = this.logs.some(file => asked.includes(path.posix.basename(file)) || output.includes(`${file}:`)) || /\.log\b|\blogs?\/\*/.test(asked);
	}

	/**
	 * What to ask before the finish, or undefined. `edits` are the edits of the turn, empty when they are not known.
	 * After a small fix whose tests passed the nearby cases are not asked for: that cost 3 to 5 steps and found nothing.
	 */
	finishNudge(changedFiles: readonly string[], edits: readonly EditRecord[], testsPassed = false): string | undefined {
		const code = changedFiles.filter(file => CODE_FILE.test(file) && !TEST_FILE.test(file.split(path.sep).join('/')));
		if (this.logs.length > 0 && !this.logSeen && !this.logAsked && changedFiles.length > 0) {
			this.logAsked = true;
			return `Before you finish: this is about a timeout, and you did not open the log files of the project:\n${this.logList()}\nRead the part around the timeout now. If it shows another cause than the one you fixed, fix that cause and run the check again. Then finish, and name the log lines that show the cause.`;
		}
		if (this.fix && !this.casesAsked && code.length > 0 && (edits.length === 0 || changesLogic(edits)) && !(testsPassed && isSmallFix(edits))) {
			this.casesAsked = true;
			return NEARBY_CASES;
		}
		return undefined;
	}

	private logList(): string {
		const more = this.logs.length - MAX_LOGS;
		return `${this.logs.slice(0, MAX_LOGS).map(file => `- ${file}`).join('\n')}${more > 0 ? `\n- and ${more} more` : ''}`;
	}
}
