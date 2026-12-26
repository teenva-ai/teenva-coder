const LIMIT = 40;

/** The newest comment as one line of plain text for the notification. */
export function notification(comments) {
	const newest = comments.at(-1);
	if (!newest) {
		return 'No comments yet';
	}
	const text = newest.text.replaceAll('\n', ' ');
	return `${newest.author.trim()}: ${text.length > LIMIT ? `${text.slice(0, LIMIT - 1)}…` : text}`;
}
