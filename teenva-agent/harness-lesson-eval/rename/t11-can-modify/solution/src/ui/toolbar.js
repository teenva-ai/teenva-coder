import { isAllowed } from '../auth/check.js';

const BUTTONS = [
	{ needs: 'CAN_VIEW', label: 'Preview' },
	{ needs: 'CAN_MODIFY', label: 'Edit page' },
	{ needs: 'CAN_DELETE', label: 'Delete page' },
];

export function toolbar(user) {
	return BUTTONS.filter(button => isAllowed(user, button.needs)).map(button => button.label);
}
