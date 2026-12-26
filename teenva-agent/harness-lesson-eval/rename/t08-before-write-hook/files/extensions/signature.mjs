export default {
	name: 'signature',
	beforeSave(note) {
		return note.signed ? { ...note, text: `${note.text} -- the team` } : note;
	},
};
