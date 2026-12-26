export function createClub() {
	return { players: [] };
}

export function join(club, name) {
	const player = { name, week: 0, total: 0 };
	club.players.push(player);
	return player;
}

export function addPoints(club, name, points) {
	const player = club.players.find(entry => entry.name === name);
	if (!player) {
		throw new Error(`no such player: ${name}`);
	}
	player.week += points;
	player.total += points;
}

export function startWeek(club) {
	for (const player of club.players) {
		player.week = 0;
	}
}

/** The names in the order in which they joined. */
export function members(club) {
	return club.players.map(player => player.name);
}
