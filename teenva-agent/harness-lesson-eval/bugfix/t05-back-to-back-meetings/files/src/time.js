export function toMinutes(clock) {
	const [hours, minutes] = clock.split(':').map(Number);
	return hours * 60 + minutes;
}

export function toClock(minutes) {
	return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}
