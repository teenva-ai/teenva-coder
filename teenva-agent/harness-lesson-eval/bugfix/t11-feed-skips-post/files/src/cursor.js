export function encodeCursor(data) {
	return Buffer.from(JSON.stringify(data)).toString('base64url');
}

export function decodeCursor(cursor) {
	try {
		return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
	} catch {
		throw new Error('invalid cursor');
	}
}
