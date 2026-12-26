import { Widget } from './widget.js';

export class Dialog extends Widget {
	get title() {
		return this.options.title ?? 'Notice';
	}

	close(reason = 'button') {
		if (!this.open) return;
		this.open = false;
		this.notify('onDismiss', reason);
	}

	key(name) {
		if (name === 'Escape') this.close('escape');
	}
}
