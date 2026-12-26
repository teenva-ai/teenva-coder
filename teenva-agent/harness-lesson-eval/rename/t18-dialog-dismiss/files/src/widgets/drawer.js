import { Widget } from './widget.js';

export class Drawer extends Widget {
	close() {
		this.open = false;
		this.notify('onClose', this.options.side ?? 'left');
	}
}
