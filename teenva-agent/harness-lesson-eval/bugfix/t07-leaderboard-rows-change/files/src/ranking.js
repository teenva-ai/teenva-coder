/** Orders players by points, highest first. Equal points share a rank: 1, 2, 2, 4. */
export function rankBy(players, field) {
	players.sort((a, b) => b[field] - a[field]);
	players.forEach((player, index) => {
		const previous = players[index - 1];
		player.rank = previous && previous[field] === player[field] ? previous.rank : index + 1;
	});
	return players;
}
