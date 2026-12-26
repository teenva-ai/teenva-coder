import { formatDuration } from './format.js';

export function totalSeconds(workout) {
	return workout.sets.reduce((total, set) => total + set.seconds + (set.rest ?? 0), 0);
}

export function summary(workout) {
	const total = totalSeconds(workout);
	const average = workout.sets.length > 0 ? total / workout.sets.length : 0;
	return `${workout.name}: ${formatDuration(total)}, ${formatDuration(average)} per set`;
}
