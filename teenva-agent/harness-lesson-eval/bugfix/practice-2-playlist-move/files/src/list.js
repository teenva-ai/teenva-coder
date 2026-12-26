/** A copy of the list with the item at `from` moved to position `to`. */
export function moveItem(list, from, to) {
	const copy = [...list];
	const [item] = copy.splice(from, 1);
	copy.splice(to, 0, item);
	return copy;
}

export function checkIndex(list, index) {
	if (!Number.isInteger(index) || index < 0 || index >= list.length) {
		throw new RangeError(`no song at position ${index}`);
	}
}
