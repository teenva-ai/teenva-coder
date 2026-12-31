/** Enforces the lessons the backend injected on this Coder turn. */

export interface InjectedLesson {
	id: string;
	rule: string;
	status?: string;
	apply_mode?: string;
}

export type LessonVerdict = 'followed' | 'ignored' | 'not seen';

export interface LessonFollow {
	id: string;
	verdict: LessonVerdict;
	detail?: string;
}

export interface LessonToolCall {
	name: string;
	input: unknown;
}

export type LessonReviewer = (prompt: string) => Promise<string>;

const MAX_FINISH_REFUSALS = 2;
const READ_NAMES = new Set(['read_file', 'read_files', 'copilot_readFile']);
const EDIT_NAMES = new Set([
	'create_file', 'replace_string_in_file', 'multi_replace_string_in_file', 'insert_edit_into_file',
	'apply_patch', 'edit', 'delete_file', 'copilot_replaceString', 'copilot_createFile', 'copilot_applyPatch',
	'copilot_insertEdit', 'copilot_multiReplaceString',
]);
const TERMINAL_NAMES = new Set(['run_in_terminal', 'run_terminal', 'copilot_runInTerminal']);
const CHECK_NAMES = new Set(['get_errors', 'run_tests', 'runTests', 'copilot_getErrors', 'run_in_terminal', 'run_terminal']);
const USER_PATH_NAMES = new Set(['browser', 'fetch_url', 'open_browser']);

let incoming: InjectedLesson[] = [];

export function rememberIncomingLessons(raw: unknown): void {
	incoming = parseLessons(raw);
}

export function takeIncomingLessons(): InjectedLesson[] {
	const held = incoming;
	return held;
}

export function parseLessons(raw: unknown): InjectedLesson[] {
	if (!Array.isArray(raw)) {
		return [];
	}
	const lessons: InjectedLesson[] = [];
	for (const item of raw) {
		if (!item || typeof item !== 'object') {
			continue;
		}
		const row = item as Record<string, unknown>;
		const id = typeof row.id === 'string' ? row.id.trim() : '';
		const rule = typeof row.rule === 'string' ? row.rule.trim() : '';
		if (!id || !rule) {
			continue;
		}
		lessons.push({
			id,
			rule,
			status: typeof row.status === 'string' ? row.status : undefined,
			apply_mode: 'apply',
		});
	}
	return lessons;
}

export function lessonKind(rule: string): 'reread' | 'map' | 'stop' | 'scratch' | 'userpath' | 'review' {
	const text = rule.toLowerCase();
	if (text.includes('read each needed file once') || text.includes('do not read the same file again') || text.includes('focused view') || text.includes('shown range')) {
		return 'reread';
	}
	if (text.includes('start editing') || text.includes('mapped the files') || text.includes('shown lines already cover')) {
		return 'map';
	}
	if (text.includes('one short summary and stop') || text.includes('do not keep calling tools after that summary') || text.includes('do not restart that finished work after the summary')) {
		return 'stop';
	}
	if (text.includes('scratch file') || text.includes('temporary debug')) {
		return 'scratch';
	}
	if (text.includes('open the screen') || text.includes('call the route')) {
		return 'userpath';
	}
	return 'review';
}

export const SUMMARY_STOP = 'The work is in the tree, the check passed, and a summary was already written. Stop.';

export function looksLikeSummary(text: string): boolean {
	const line = text.trim().split('\n')[0] ?? '';
	return /^(done|fixed|verified|finished)\b/i.test(line) || /\b(all \d+ tests pass|tests pass|work is finished)\b/i.test(text);
}

function toolName(name: string): string {
	return name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : name;
}

function asRecord(input: unknown): Record<string, unknown> {
	if (input && typeof input === 'object' && !Array.isArray(input)) {
		return input as Record<string, unknown>;
	}
	if (typeof input === 'string') {
		try {
			const parsed = JSON.parse(input);
			return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
		} catch {
			return {};
		}
	}
	return {};
}

export function pathsFromCall(call: LessonToolCall): string[] {
	const input = asRecord(call.input);
	const paths: string[] = [];
	const add = (value: unknown) => {
		if (typeof value === 'string' && value.trim()) {
			paths.push(value.trim());
		}
	};
	add(input.path);
	add(input.filePath);
	add(input.file);
	if (Array.isArray(input.files)) {
		for (const file of input.files) {
			if (typeof file === 'string') {
				add(file);
			} else if (file && typeof file === 'object') {
				add((file as Record<string, unknown>).path);
			}
		}
	}
	const command = typeof input.command === 'string' ? input.command : typeof input.cmd === 'string' ? input.cmd : '';
	if (command && TERMINAL_NAMES.has(toolName(call.name))) {
		for (const match of command.matchAll(/(?:^|[\s"'=])((?:\.{0,2}\/)?[\w./-]+\.[\w]+)/g)) {
			add(match[1]);
		}
	}
	return paths;
}

function scratchPath(file: string): boolean {
	const base = file.split('/').pop() ?? file;
	return /^(debug[-_.]|zz[-_]|scratch[-_.])/i.test(base) || /debug[-_.].*\.(ts|js|py)$/i.test(base);
}

function userFacingPath(file: string): boolean {
	return /(^|\/)(app|pages|components|routes)\//.test(file) || /\.(tsx|jsx|vue)$/.test(file);
}

export interface TreeFile {
	path: string;
	text: string;
}

export function namedUserTargets(request: string): string[] {
	const text = request.toLowerCase();
	const targets: string[] = [];
	// A bare "list", "page" or "details" is ordinary coding talk. Require a request to open or click through a screen.
	if (/\b(?:click|open|show|visit|go to)\b/.test(text) && /\b(?:page|screen|details|list|button|menu)\b/.test(text)) {
		targets.push('page');
	}
	if (/\b(?:call|open|hit|fetch|request)\b[\s\S]{0,40}\b(?:api|route|endpoint|proxy)\b/.test(text)
		|| /\b(?:api|route|endpoint|proxy)\b[\s\S]{0,40}\b(?:call|open|hit|fetch|request)\b/.test(text)
		|| /\bcreate the api\b/.test(text)) {
		targets.push('route');
	}
	for (const match of request.matchAll(/(^|[\s(])(\/[A-Za-z0-9_./[\]-]+)/g)) {
		const path = match[2].toLowerCase();
		if (path.split('/').filter(Boolean).length >= 2 || /^\/(api|office|shop|warehouse)\b/.test(path)) {
			targets.push(path);
		}
	}
	return [...new Set(targets)];
}

export function needsEntryPoint(request: string): boolean {
	return /\b(click|list)\b/i.test(request) && /\b(page|details|open)\b/i.test(request);
}

export function entryPointPresent(files: readonly TreeFile[]): boolean {
	return files.some(file => {
		const listLike = /(^|\/)(page|list|table|parcels|orders)\b/i.test(file.path) || /list|table/i.test(file.path);
		const links = /(href|to|push|navigate|router\.|Link)[^;\n]{0,80}(\[id\]|detail|\/[A-Za-z0-9_-]+\/)/i.test(file.text);
		return listLike && links;
	});
}

export function openedNamedPath(request: string, opened: readonly string[]): boolean {
	const blob = opened.join('\n').toLowerCase();
	if (!blob.trim()) {
		return false;
	}
	const paths = namedUserTargets(request).filter(target => target.startsWith('/'));
	if (paths.length > 0 && !paths.some(path => blob.includes(path) || blob.includes(path.replace(/\[id\]/g, '')))) {
		return false;
	}
	const targets = namedUserTargets(request);
	if (/\bdetails\b/i.test(request) && targets.includes('page') && !/(detail|parcels\/|orders\/)/i.test(blob)) {
		return false;
	}
	if (targets.includes('route') && !/(curl|fetch|wget|\/api\/)/i.test(blob)) {
		return false;
	}
	if (targets.includes('page') && !/(page|screen|http|localhost|127\.0\.0\.1|parcels|orders|browser|fetch)/i.test(blob)) {
		return false;
	}
	return true;
}

export class LessonGuard {
	private lessons: InjectedLesson[] = [];
	private readonly read = new Set<string>();
	private readonly changed = new Set<string>();
	private readonly created = new Set<string>();
	private readonly refusals = new Map<string, number>();
	private summaryWritten = false;
	private checkPassed = false;
	private finishAccepted = false;
	private finishRefusals = 0;
	private userPathOpened = false;
	private readonly opened: string[] = [];
	private request = '';
	private tree: TreeFile[] = [];
	private lastVerdicts: LessonFollow[] | undefined;

	setRequest(request: string): void {
		if (request.trim()) {
			this.request = request;
		}
	}

	setTree(files: readonly TreeFile[]): void {
		this.tree = [...files];
	}

	/** Summary written after a passing check. Finish checks still run once before the turn ends. */
	get readyToStop(): boolean {
		return this.summaryWritten && this.checkPassed;
	}

	get shouldEndTurn(): boolean {
		return this.readyToStop && this.finishAccepted;
	}

	setLessons(lessons: readonly InjectedLesson[]): void {
		if (this.lessons.length === 0 && lessons.length > 0) {
			this.lessons = [...lessons];
		}
	}

	get active(): boolean {
		return this.lessons.length > 0;
	}

	get stopReason(): string | undefined {
		return undefined;
	}

	has(kind: ReturnType<typeof lessonKind>): boolean {
		return this.lessons.some(lesson => lessonKind(lesson.rule) === kind);
	}

	noteAssistant(text: string): void {
		if (looksLikeSummary(text)) {
			this.summaryWritten = true;
		}
	}

	noteCheck(passed: boolean): void {
		this.checkPassed = passed;
	}

	get mayStopVerifyNudge(): boolean {
		return this.readyToStop;
	}

	beforeTool(call: LessonToolCall): { message: string; stopTurn: boolean; cleanStop?: boolean } | undefined {
		const name = toolName(call.name);
		if (this.shouldEndTurn && name !== 'finish' && name !== 'task_complete') {
			return { message: SUMMARY_STOP, stopTurn: true, cleanStop: true };
		}
		return undefined;
	}

	afterTool(call: LessonToolCall, failed: boolean): void {
		if (failed) {
			return;
		}
		const openedName = toolName(call.name);
		const opened = USER_PATH_NAMES.has(openedName) || (TERMINAL_NAMES.has(openedName) && /\b(curl|wget|fetch)\b/.test(String(asRecord(call.input).command ?? '')));
		if (opened) {
			this.userPathOpened = true;
			this.opened.push(`${openedName} ${JSON.stringify(call.input ?? {})}`);
		}
		if (!this.active) {
			return;
		}
		const name = toolName(call.name);
		const paths = pathsFromCall(call);
		if (READ_NAMES.has(name) || (TERMINAL_NAMES.has(name) && /\b(cat|sed|head|tail)\b/.test(String(asRecord(call.input).command ?? '')))) {
			for (const file of paths) {
				this.read.add(file);
			}
		}
		if (EDIT_NAMES.has(name)) {
			this.checkPassed = false;
			this.summaryWritten = false;
			this.finishAccepted = false;
			for (const file of paths) {
				this.changed.add(file);
				if (name === 'create_file' || name === 'copilot_createFile') {
					this.created.add(file);
				}
				this.read.add(file);
			}
		}
		if (CHECK_NAMES.has(name)) {
			this.checkPassed = true;
		}
	}

	async finish(reviewer: LessonReviewer | undefined, diff: string, request: string): Promise<{ refusal?: string; verdicts: LessonFollow[]; stopTurn: boolean }> {
		this.setRequest(request);
		const pathMiss = this.userPathRefusal();
		if (pathMiss) {
			return this.holdFinish('userpath', pathMiss, []);
		}
		if (!this.active) {
			this.finishAccepted = true;
			return { verdicts: [], stopTurn: this.shouldEndTurn };
		}
		if (this.lastVerdicts && !reviewer) {
			const ignored = this.lastVerdicts.filter(item => item.verdict === 'ignored');
			if (ignored.length === 0) {
				this.finishAccepted = true;
				return { verdicts: this.lastVerdicts, stopTurn: this.shouldEndTurn };
			}
		}
		const verdicts = this.mechanicalVerdicts();
		const pending = this.lessons.filter(lesson => {
			const kind = lessonKind(lesson.rule);
			return kind === 'review' || kind === 'reread' || kind === 'map';
		});
		const changed = this.changed.size > 0 || diff.trim().length > 0;
		if (pending.length > 0 && changed) {
			const reviewed = reviewer ? await reviewer(reviewPrompt(request, diff, pending)) : '';
			verdicts.push(...parseReview(reviewed, pending));
		}
		const ignored = verdicts.filter(item => item.verdict === 'ignored');
		if (ignored.length === 0) {
			this.lastVerdicts = verdicts;
			this.finishAccepted = true;
			return { verdicts, stopTurn: this.shouldEndTurn };
		}
		const first = ignored[0];
		const lesson = this.lessons.find(item => item.id === first.id);
		return this.holdFinish(first.id, `Lesson ignored: ${lesson?.rule ?? first.id}. ${first.detail ?? 'Do the action the lesson names, then finish.'}`, verdicts);
	}

	/** A finish refusal stays in the turn a couple of times. After that the turn can end, so a stuck check cannot use up the request cap. */
	private holdFinish(key: string, message: string, verdicts: LessonFollow[]): { refusal?: string; verdicts: LessonFollow[]; stopTurn: boolean } {
		this.reopenAfterRefusal();
		this.finishRefusals++;
		if (this.finishRefusals > MAX_FINISH_REFUSALS) {
			this.lastVerdicts = verdicts;
			this.finishAccepted = true;
			return { verdicts, stopTurn: this.shouldEndTurn };
		}
		const refusal = this.refuse(key, message);
		return { refusal: refusal.message, verdicts, stopTurn: refusal.stopTurn };
	}

	/** A finish refusal means the summary was early. Leave the turn open so the missing work can still run. */
	private reopenAfterRefusal(): void {
		this.finishAccepted = false;
		this.summaryWritten = false;
	}

	mechanicalVerdicts(): LessonFollow[] {
		const verdicts: LessonFollow[] = [];
		for (const lesson of this.lessons) {
			const kind = lessonKind(lesson.rule);
			if (kind === 'review' || kind === 'reread' || kind === 'map') {
				continue;
			}
			if (kind === 'scratch') {
				const left = [...this.created].filter(scratchPath);
				verdicts.push(left.length ? { id: lesson.id, verdict: 'ignored', detail: `Remove ${left[0]} before finish.` } : { id: lesson.id, verdict: this.created.size ? 'followed' : 'not seen' });
				continue;
			}
			if (kind === 'userpath') {
				const miss = this.userPathRefusal();
				const ui = [...this.changed].some(userFacingPath) || namedUserTargets(this.request).length > 0;
				if (!ui) {
					verdicts.push({ id: lesson.id, verdict: 'not seen' });
				} else if (miss) {
					verdicts.push({ id: lesson.id, verdict: 'ignored', detail: miss });
				} else {
					verdicts.push({ id: lesson.id, verdict: 'followed' });
				}
				continue;
			}
			verdicts.push({ id: lesson.id, verdict: this.refusals.has(kind) ? 'followed' : 'not seen' });
		}
		return verdicts;
	}

	private userPathRefusal(): string | undefined {
		const targets = namedUserTargets(this.request);
		const ui = [...this.changed].some(userFacingPath);
		if (targets.length === 0 && !ui) {
			return undefined;
		}
		if ((targets.length > 0 || ui) && !this.userPathOpened) {
			return 'Open the screen or call the route a user would use.';
		}
		if (targets.length > 0 && !openedNamedPath(this.request, this.opened)) {
			return 'Open the screen or call the route this request named.';
		}
		if (needsEntryPoint(this.request) && this.tree.length > 0 && !entryPointPresent(this.tree)) {
			return 'The list or control a user would click does not open the page this request named.';
		}
		return undefined;
	}

	/** A lesson refusal stays with the model. The turn continues so the missing work can still run. */
	private refuse(key: string, message: string): { message: string; stopTurn: boolean } {
		const count = (this.refusals.get(key) ?? 0) + 1;
		this.refusals.set(key, count);
		return { message, stopTurn: false };
	}
}

export function reviewPrompt(request: string, diff: string, lessons: readonly InjectedLesson[]): string {
	return [
		'Judge each lesson against this turn. Reply with JSON only: [{"id":"...","verdict":"followed"|"ignored"|"not seen","detail":"..."}].',
		'Use ignored only when the lesson situation happened and the change did the opposite. Use not seen when the situation did not happen.',
		`Request:\n${request}`,
		`Diff:\n${diff || '(no diff)'}`,
		'Lessons:',
		...lessons.map(lesson => `- ${lesson.id}: ${lesson.rule}`),
	].join('\n');
}

export function parseReview(text: string, lessons: readonly InjectedLesson[]): LessonFollow[] {
	const start = text.indexOf('[');
	const end = text.lastIndexOf(']');
	let rows: unknown[] = [];
	if (start >= 0 && end > start) {
		try {
			const parsed = JSON.parse(text.slice(start, end + 1));
			rows = Array.isArray(parsed) ? parsed : [];
		} catch {
			rows = [];
		}
	}
	return lessons.map(lesson => {
		const row = rows.find(item => item && typeof item === 'object' && (item as LessonFollow).id === lesson.id) as LessonFollow | undefined;
		if (row && (row.verdict === 'followed' || row.verdict === 'ignored' || row.verdict === 'not seen')) {
			return { id: lesson.id, verdict: row.verdict, detail: row.detail };
		}
		return { id: lesson.id, verdict: 'not seen', detail: 'The lesson review did not return a verdict.' };
	});
}

let activeGuard: LessonGuard | undefined;

export async function reportLessonFollow(remote: { baseUrl: string; apiKey?: string; fetchImpl?: typeof fetch } | undefined, verdicts: readonly LessonFollow[]): Promise<void> {
	if (!remote?.baseUrl || verdicts.length === 0) {
		return;
	}
	const fetchImpl = remote.fetchImpl ?? fetch;
	try {
		await fetchImpl(`${remote.baseUrl.replace(/\/$/, '')}/experience/lesson-follow`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				...(remote.apiKey ? { Authorization: `Bearer ${remote.apiKey}` } : {}),
			},
			body: JSON.stringify({ verdicts }),
		});
	} catch {
		// The turn result stays local when the follow report cannot be stored.
	}
}

export function beginLessonTurn(): LessonGuard {
	activeGuard = new LessonGuard();
	return activeGuard;
}

export function currentLessonGuard(): LessonGuard {
	activeGuard ??= new LessonGuard();
	activeGuard.setLessons(takeIncomingLessons());
	return activeGuard;
}
