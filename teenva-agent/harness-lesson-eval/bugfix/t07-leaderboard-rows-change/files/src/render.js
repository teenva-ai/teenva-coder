const medals = ['gold', 'silver', 'bronze'];

export function renderBoard(board) {
	return board.map(row => `${row.rank} ${row.name}`).join(', ');
}

export function medalOf(board, name) {
	const row = board.find(entry => entry.name === name);
	return row ? medals[row.rank - 1] : undefined;
}
