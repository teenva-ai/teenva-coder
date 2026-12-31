/** The editor and the standalone runtime offer the same tools under different names. */
export type WorkingStyleHost = 'editor' | 'standalone';

const TOOL_NAMES: Record<WorkingStyleHost, { todo: string; check: string; ask: string; subagent: string }> = {
	editor: { todo: 'manage_todo_list', check: 'get_errors', ask: 'vscode_askQuestions', subagent: 'runSubagent' },
	standalone: { todo: 'todo_write', check: 'run_tests', ask: 'ask_user', subagent: 'task' },
};

/**
 * When to hand work to a subagent. Static text (no dates, no counts) so the prompt prefix stays stable, and short,
 * because it is sent on every turn of every task, including small ones.
 */
export function delegationNote(host: WorkingStyleHost = 'editor'): string {
	if (host === 'editor') {
		return `# Delegating

- Use runSubagent for broad exploration across many files, or for a review of a large change. Ask a precise question and ask for findings with paths and what was not checked.
- Independent questions may run as separate subagents in the same turn.
- Do not delegate a small fix, a single file read, or a step you can do in one or two tool calls.`;
	}
	return `# Delegating

- Use task only for broad exploration across many files, or for a review of a large change. Ask a precise question and ask for a short answer.
- Run independent subtasks in the same turn so they go in parallel.
- Do not delegate a small fix, a single file read, or a step you can do in one or two tool calls.`;
}

/** The editor's version of {@link delegationNote}. */
export const DELEGATION_NOTE = delegationNote();

/** On unless `TEENVA_DELEGATION_NOTE` is `0`, `off`, `false` or `no`. */
export function delegationNoteEnabled(env: Record<string, string | undefined> = typeof process === 'undefined' ? {} : process.env): boolean {
	return !/^(0|off|false|no)$/i.test((env.TEENVA_DELEGATION_NOTE ?? '').trim());
}

/**
 * Added to the editor prompt next to the workspace boundary. It keeps small tasks short:
 * every extra model turn resends the whole prompt, so fewer turns is the biggest lever.
 */
function workingStyleBase(host: WorkingStyleHost): string {
	const tools = TOOL_NAMES[host];
	return `# Working style

- For a small change or a bug fix, read the file you will change and the places that use it, then edit. For a broad or unclear task, search until you can name the files to change, then stop searching.
- Change only what the task needs. Do not add dependencies, refactor, or fix old problems unless the user asked. Mention them at the end instead.
- When you need several files or searches that do not depend on each other, request them in one turn by calling the tools together. Each extra turn resends the whole prompt.
- Search before guessing a path. Read a file before your first edit to it. Do not read it again while you still have it in this conversation, unless it changed or an edit failed. Search results and attached excerpts are not a full read.
- Do not narrate each step. Keep messages short.

# Doing it right

- Use ${tools.todo} only for work with three or more real steps. Do not write a separate checklist in your messages.
- Do not describe each file before you edit it. After making changes, end with a short summary: what changed, how it was checked, and anything the user asked for that is not done.
- Before you change a function, class or variable, read its definition and search for where it is used. Do not edit from a name alone.
- For a bug fix, first find a check that shows the bug: a failing test, a command, or an error from ${tools.check}. Make the fix. Run the same check again.
- If the same approach failed twice, find out why, then change the approach.
- After the last edit of a logical change, run the narrowest check that covers it: ${tools.check} on the changed files, the related test, or the build. Do not check after every single edit. Say a change is done or fixed only after its check passed. If no check exists, say so and finish.
- Ask the user, with ${tools.ask}, only when the answer changes the work and cannot be found in the workspace, or when a different approach has also failed. In Autopilot, do not ask: choose a sensible default and state it, or finish and report the blocker.`;
}

/** The whole block with the tool names of `host`. */
export function workingStyleNote(host: WorkingStyleHost = 'editor', env?: Record<string, string | undefined>): string {
	return delegationNoteEnabled(env) ? `${workingStyleBase(host)}\n\n${delegationNote(host)}` : workingStyleBase(host);
}

/** The block the editor sends. Read once at load, so it is the same text on every turn. */
export const WORKING_STYLE_NOTE = workingStyleNote();
