export const trim = {
	name: 'trim',
	beforeWrite: note => ({ ...note, text: note.text.trim() }),
};
