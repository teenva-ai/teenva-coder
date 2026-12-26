import { withHooks } from './lifecycle.js';

export function createStore(manager) {
	const notes = new Map();
	return {
		notes,
		save: withHooks(manager, ['beforeWrite', 'afterSave'], note => notes.set(note.id, note)),
		remove: withHooks(manager, ['beforeRemove', 'afterRemove'], note => notes.delete(note.id)),
	};
}
