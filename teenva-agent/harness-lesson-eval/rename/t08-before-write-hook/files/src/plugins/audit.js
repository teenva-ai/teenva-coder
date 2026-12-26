export function audit() {
	const lines = [];
	const record = verb => note => {
		lines.push(`${verb} ${note.id}`);
	};
	return { name: 'audit', lines, afterSave: record('saved'), beforeRemove: record('removing') };
}
