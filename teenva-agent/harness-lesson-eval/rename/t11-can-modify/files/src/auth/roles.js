import { CAN_DELETE, CAN_EDIT, CAN_EDIT_ROLES, CAN_VIEW } from './permissions.js';

export const ROLES = {
	guest: [CAN_VIEW],
	author: [CAN_VIEW, CAN_EDIT],
	admin: [CAN_VIEW, CAN_EDIT, CAN_EDIT_ROLES, CAN_DELETE],
};
