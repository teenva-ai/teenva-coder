/** Plays steps such as `['type', 'x']`, `['backspace', 2]` or `['undo']` on an editor. */
export function play(editor, steps) {
	for (const [action, ...args] of steps) {
		editor[action](...args);
	}
	return editor.text;
}
