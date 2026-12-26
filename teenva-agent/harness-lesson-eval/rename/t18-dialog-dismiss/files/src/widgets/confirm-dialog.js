import { Dialog } from './dialog.js';

export class ConfirmDialog extends Dialog {
	accept() {
		this.open = false;
		this.notify('onAccept');
		this.notify('onClose', 'accepted');
	}
}
