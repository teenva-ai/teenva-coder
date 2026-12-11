export interface ScheduleSpec {
	name: string;
	prompt: string;
	mcpServers: string[];
}

/** A scheduled run may use only MCP servers named on the environment allowlist. */
export function scheduleBlockReason(servers: readonly string[], allowlist: readonly string[]): string | undefined {
	const allowed = new Set(allowlist);
	const blocked = servers.filter(server => server.length > 0 && !allowed.has(server));
	if (blocked.length === 0) {
		return undefined;
	}
	return `Scheduled run refused. MCP servers not on the environment allowlist: ${blocked.join(', ')}.`;
}

export function parseSchedule(raw: string): ScheduleSpec | undefined {
	try {
		const record = asRecord(JSON.parse(raw));
		if (!record || typeof record.name !== 'string' || typeof record.prompt !== 'string' || !Array.isArray(record.mcpServers)) {
			return undefined;
		}
		const mcpServers: string[] = [];
		for (const server of record.mcpServers) {
			if (typeof server !== 'string' || server.trim().length === 0) {
				return undefined;
			}
			mcpServers.push(server.trim());
		}
		const prompt = record.prompt.trim();
		if (prompt.length === 0) {
			return undefined;
		}
		return { name: record.name.trim(), prompt, mcpServers };
	} catch {
		return undefined;
	}
}

export function parseAllowlist(value: string | undefined): string[] {
	if (!value) {
		return [];
	}
	return value.split(',').map(item => item.trim()).filter(item => item.length > 0);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
		return Object.fromEntries(Object.entries(value));
	}
	return undefined;
}
