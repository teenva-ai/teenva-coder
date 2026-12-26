export function requireLogin(request) {
	return request.user ? null : { status: 401 };
}

export function requireAdmin(request) {
	return request.user?.admin ? null : { status: 403 };
}
