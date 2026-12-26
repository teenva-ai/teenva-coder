export const trim = {
	name: 'trim',
	beforeSave: note => ({ ...note, text: note.text.trim() }),
};
