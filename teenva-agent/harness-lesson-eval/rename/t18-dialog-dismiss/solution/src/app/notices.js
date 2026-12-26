import { Dialog } from '../widgets/index.js';

export function showNext(queue, shown) {
	const title = queue.shift();
	if (!title) return null;
	const options = { title };
	options.onDismiss = () => showNext(queue, shown);
	const dialog = new Dialog(options);
	shown.push(dialog);
	return dialog;
}
