export function openDatabase() {
	return pool.connect();
}

export function closePool() {
	return pool.end();
}
