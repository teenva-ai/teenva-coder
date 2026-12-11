export function restoreSession(id: string) {
	return store.read(id);
}

export function discardDraft() {
	return store.clear();
}
