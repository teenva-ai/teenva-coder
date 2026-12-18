/**
 * The finish gate checked files and diagnostics but never the todo list, so a model could call finish with
 * items still "not started" or "in progress". These helpers are pure: the editor gate and the standalone
 * `FinishGuard` give the same answer from the same list.
 */

export interface TodoLike {
	content?: string;
	title?: string;
	status?: string;
}

/** Statuses that mean the item still needs work. Anything else (completed, done, cancelled, skipped) is closed. */
const OPEN_STATUSES = new Set(['not-started', 'not_started', 'notstarted', 'pending', 'todo', 'open', 'in-progress', 'in_progress', 'inprogress', 'active']);

const DEFAULT_MAX = 8;
const TEXT_CAP = 120;

function todoText(todo: TodoLike): string {
	const raw = (todo.content ?? todo.title ?? '').replace(/\s+/g, ' ').trim();
	return raw.length > TEXT_CAP ? `${raw.slice(0, TEXT_CAP - 3)}...` : raw;
}

function normalizedStatus(todo: TodoLike): string {
	return (todo.status ?? 'pending').trim().toLowerCase().replace(/\s+/g, '-');
}

/** The todos that are not finished, in list order. Items with no text are ignored. */
export function openTodos<T extends TodoLike>(todos: readonly T[] | undefined): T[] {
	return (todos ?? []).filter(todo => todoText(todo).length > 0 && OPEN_STATUSES.has(normalizedStatus(todo)));
}

function label(todo: TodoLike): string {
	const status = normalizedStatus(todo).replace(/_/g, '-');
	return /^in-?progress$|^active$/.test(status) ? 'in-progress' : 'not-started';
}

function describe(list: readonly TodoLike[], max: number): string {
	const shown = list.slice(0, max).map(todo => `- [${label(todo)}] ${todoText(todo)}`);
	if (list.length > max) {
		shown.push(`- ... and ${list.length - max} more`);
	}
	return shown.join('\n');
}

/**
 * The nudge sent once before the finish, or undefined when nothing is open. It asks for one of three outcomes per
 * item so a model that really is done can say so in one message.
 */
export function openTodosNudge(todos: readonly TodoLike[] | undefined, options: { max?: number } = {}): string | undefined {
	const open = openTodos(todos);
	if (open.length === 0) {
		return undefined;
	}
	const max = Math.max(1, options.max ?? DEFAULT_MAX);
	const count = open.length === 1 ? '1 todo is' : `${open.length} todos are`;
	return `${count} still open in your todo list:\n${describe(open, max)}\nFinish each one, mark it done in the todo list, or say in your final answer why it is dropped. Then finish.`;
}

/** The one-line note a finish carries when the model was already asked and finished anyway. */
export function openTodosWarning(todos: readonly TodoLike[] | undefined, options: { max?: number } = {}): string | undefined {
	const open = openTodos(todos);
	if (open.length === 0) {
		return undefined;
	}
	const max = Math.max(1, Math.min(options.max ?? DEFAULT_MAX, 3));
	const names = open.slice(0, max).map(todo => JSON.stringify(todoText(todo)));
	const more = open.length > max ? ` and ${open.length - max} more` : '';
	return `todo check: ${open.length} todo(s) were still open at finish: ${names.join(', ')}${more}`;
}
