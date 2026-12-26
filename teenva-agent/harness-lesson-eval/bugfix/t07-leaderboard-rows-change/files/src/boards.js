import { rankBy } from './ranking.js';

export function weeklyBoard(club) {
	return rankBy(club.players, 'week');
}

export function allTimeBoard(club) {
	return rankBy(club.players, 'total');
}
