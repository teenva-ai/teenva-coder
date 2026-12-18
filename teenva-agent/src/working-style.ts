/**
 * When to hand work to a subagent. Static text (no dates, no counts) so the prompt prefix stays stable, and short,
 * because it is sent on every turn of every task, including small ones.
 */
export const DELEGATION_NOTE = `# Delegating

- Use a subagent (task with explore or review) for broad exploration across many files, or for a review of a large change. Ask a precise question and ask for a short answer.
- Run independent subtasks in the same turn so they go in parallel.
- Use best_of_n only for a hard task with several plausible fixes that a test can compare.
- Do not delegate a small fix, a single file read, or a step you can do in one or two tool calls.`;

/** On unless `TEENVA_DELEGATION_NOTE` is `0`, `off`, `false` or `no`. */
export function delegationNoteEnabled(env: Record<string, string | undefined> = typeof process === 'undefined' ? {} : process.env): boolean {
	return !/^(0|off|false|no)$/i.test((env.TEENVA_DELEGATION_NOTE ?? '').trim());
}

/**
 * Added to the editor prompt next to the workspace boundary. It keeps small tasks short:
 * every extra model turn resends the whole prompt, so fewer turns is the biggest lever.
 */
const WORKING_STYLE_BASE = `# Working style

- For a small change or a bug fix, read the file you will change, make the edit, then check it once. Do not survey the whole repository first.
- When you need several files or searches that do not depend on each other, request them in one turn by calling the tools together. Each extra turn resends the whole prompt.
- Search before guessing a path. Do not re-read a file you already have unless it changed.
- Do not narrate each step. Keep messages short.

# Doing it right

- Requirements: for a task with several parts, first restate what was asked as a short checklist ("- [ ] ..."). When you finish, say which items are done and which are not.
- Before you change a function, class or variable, read its definition and search for where it is used. Do not edit from a name alone.
- For a bug fix, first find a check that shows the bug: a failing test, a command, or an error from get_errors. Make the fix. Run the same check again.
- After every edit, run a check: get_errors on the changed files, or the project's tests or build. Do not say a change is done or fixed until a check passed. If you cannot run one, say so plainly.
- If the same approach failed twice, stop. Re-read the code and the error, say what you got wrong, and try a different approach.`;

/** The block the editor sends. Read once at load, so it is the same text on every turn. */
export const WORKING_STYLE_NOTE = delegationNoteEnabled() ? `${WORKING_STYLE_BASE}\n\n${DELEGATION_NOTE}` : WORKING_STYLE_BASE;
