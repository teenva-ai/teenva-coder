const ENTRIES = ['pay'];

export function accountMenu(t) {
	return ENTRIES.map(entry => t(`account.${entry}`));
}
