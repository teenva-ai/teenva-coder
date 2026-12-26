export default {
	name: 'signature',
	beforeWrite(note) {
		return note.signed ? { ...note, text: `${note.text} -- the team` } : note;
	},
};
