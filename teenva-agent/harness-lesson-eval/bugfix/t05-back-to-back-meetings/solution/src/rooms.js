import { toClock, toMinutes } from './time.js';

export function createCalendar() {
	return new Map();
}

/** Books a room for one meeting. Returns false when the room is taken. */
export function bookRoom(calendar, room, from, to) {
	const meeting = { start: toMinutes(from), end: toMinutes(to) };
	if (meeting.end <= meeting.start) {
		throw new RangeError('a meeting must end after it starts');
	}
	const meetings = calendar.get(room) ?? [];
	if (meetings.some(other => other.start < meeting.end && meeting.start < other.end)) {
		return false;
	}
	calendar.set(room, [...meetings, meeting].sort((a, b) => a.start - b.start));
	return true;
}

export function agenda(calendar, room) {
	return (calendar.get(room) ?? []).map(({ start, end }) => `${toClock(start)}-${toClock(end)}`);
}
