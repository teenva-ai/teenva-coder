import type { AgentModel, ModelResponse } from '../types.ts';

/** Deterministic mock model that replays scripted tool calls / text. */
export function scriptModel(responses: readonly ModelResponse[]): AgentModel {
	let index = 0;
	return {
		async complete(): Promise<ModelResponse> {
			if (responses.length === 0) {
				return { text: 'harness script is empty' };
			}
			const response = responses[Math.min(index, responses.length - 1)];
			index++;
			return response;
		},
	};
}
