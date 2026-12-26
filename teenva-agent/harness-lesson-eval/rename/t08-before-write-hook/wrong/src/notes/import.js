export function importNotes(manager, store, list) {
	for (const note of list) {
		const prepared = manager.call('beforeWrite', note);
		store.notes.set(prepared.id, { ...prepared, imported: true });
	}
	return store.notes.size;
}
