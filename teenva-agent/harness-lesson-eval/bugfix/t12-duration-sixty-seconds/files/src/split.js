/** Splits a number of seconds into hours, minutes and the seconds that are left. */
export function splitSeconds(total) {
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	return { hours, minutes, seconds: total % 60 };
}
