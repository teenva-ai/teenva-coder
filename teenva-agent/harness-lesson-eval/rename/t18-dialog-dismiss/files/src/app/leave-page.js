import { ConfirmDialog } from '../widgets/index.js';

export function askToLeave(state) {
	const onClose = reason => {
		state.answer = reason;
	};
	return new ConfirmDialog({ title: 'Leave?', onAccept: () => { state.left = true; }, onClose });
}
