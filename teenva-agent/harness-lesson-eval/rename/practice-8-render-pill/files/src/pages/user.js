import { renderBadge as pill, renderTitle } from '../components/index.js';

export function userPage({ name, role }) {
	return `${renderTitle(name)}${pill(role)}`;
}
