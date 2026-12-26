export const days = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

export function toMinutes(clock) {
	const [hours, minutes] = clock.split(':').map(Number);
	return hours * 60 + minutes;
}

export function dayIndex(day) {
	const index = days.indexOf(day);
	if (index === -1) {
		throw new Error(`unknown day: ${day}`);
	}
	return index;
}
