import * as actions from '../state/actions.js';

export function submit(store, text) {
	if (text.trim()) store.dispatch(actions.added(text.trim()));
}
