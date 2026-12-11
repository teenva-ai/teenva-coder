export interface LoopDetectionState {
	lastToolName: string;
	lastSignature: string;
	consecutiveIdenticalCount: number;
}

export function createLoopDetectionState(): LoopDetectionState {
	return { lastToolName: '', lastSignature: '', consecutiveIdenticalCount: 0 };
}

export function toolCallSignature(input: unknown): string {
	return JSON.stringify(sortKeys(input));
}

function sortKeys(value: unknown): unknown {
	if (value === null || typeof value !== 'object') {
		return value;
	}
	if (Array.isArray(value)) {
		return value.map(sortKeys);
	}
	const sorted: Record<string, unknown> = {};
	for (const key of Object.keys(value as Record<string, unknown>).sort()) {
		sorted[key] = sortKeys((value as Record<string, unknown>)[key]);
	}
	return sorted;
}

export function inspectRepeatedCall(
	state: LoopDetectionState,
	name: string,
	input: unknown,
): 'ok' | 'soft' | 'hard' {
	const signature = toolCallSignature(input);
	if (name === state.lastToolName && signature === state.lastSignature) {
		state.consecutiveIdenticalCount++;
	} else {
		state.consecutiveIdenticalCount = 1;
	}
	state.lastToolName = name;
	state.lastSignature = signature;
	if (state.consecutiveIdenticalCount >= 5) {
		return 'hard';
	}
	if (state.consecutiveIdenticalCount === 3) {
		return 'soft';
	}
	return 'ok';
}
