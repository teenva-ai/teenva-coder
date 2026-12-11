const holders = new Map<string, { id: string; count: number }>();
let sessionCounter = 0;

export function allocateSessionId(): string {
	sessionCounter += 1;
	return `session-${sessionCounter}`;
}

/** One writer per root. The same session may re-enter. A second session is refused. */
export function claimSession(root: string, sessionId: string): string | undefined {
	const current = holders.get(root);
	if (!current) {
		holders.set(root, { id: sessionId, count: 1 });
		return undefined;
	}
	if (current.id !== sessionId) {
		return `A session is already writing ${root}. One session per worktree.`;
	}
	current.count += 1;
	return undefined;
}

export function releaseSession(root: string, sessionId: string): void {
	const current = holders.get(root);
	if (!current || current.id !== sessionId) {
		return;
	}
	current.count -= 1;
	if (current.count <= 0) {
		holders.delete(root);
	}
}
