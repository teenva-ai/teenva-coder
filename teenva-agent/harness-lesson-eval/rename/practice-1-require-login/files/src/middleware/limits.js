export function limitBody(request) {
	return (request.body ?? '').length > 20 ? { status: 413 } : null;
}
