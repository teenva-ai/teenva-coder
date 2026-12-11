export function persistCheckpoint(id: string) {
	return disk.write(id);
}
