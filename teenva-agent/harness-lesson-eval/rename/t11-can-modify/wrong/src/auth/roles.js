import { CAN_DELETE, CAN_MODIFY, CAN_EDIT_ROLES, CAN_VIEW } from './permissions.js';

export const ROLES = {
	guest: [CAN_VIEW],
	author: [CAN_VIEW, CAN_MODIFY],
	admin: [CAN_VIEW, CAN_MODIFY, CAN_EDIT_ROLES, CAN_DELETE],
};
