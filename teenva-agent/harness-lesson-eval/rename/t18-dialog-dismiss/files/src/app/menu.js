import { Drawer } from '../widgets/index.js';

export function openMenu(state) {
	return new Drawer({ side: 'right', onClose: side => { state.closed = side; } });
}
