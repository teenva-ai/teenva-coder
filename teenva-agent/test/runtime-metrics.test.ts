import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MemoryHost } from '../src/memory-host.ts';
import { runAgent } from '../src/runtime.ts';
import { parseMetricsJsonl, summarizeMetrics } from '../src/turn-timing.ts';
import { sessionMetricsPath } from '../src/workspace-state.ts';
import type { ModelClient, ModelRequest, ModelResponse } from '../src/types.ts';

const profile = { id: 'teenva-ai', vision: false, maxInputTokens: 128_000, maxOutputTokens: 16_000 };
const OFF = { review: false, requirements: false, verify: false, readBeforeEdit: false, referencesBeforeChange: false };

describe('standalone runtime metrics (P0-B.2.F2)', () => {
	it('writes a .metrics.jsonl line for each model turn', async () => {
		const host = new MemoryHost('/work');
		host.files.set('/work/src/msg.ts', "export const msg = 'recieve me';\n");
		let turns = 0;
		const model: ModelClient = {
			async complete(request: ModelRequest): Promise<ModelResponse> {
				turns++;
				if (turns === 1) {
					return {
						toolCalls: [{ id: 'e', name: 'edit', input: { path: 'src/msg.ts', old: "export const msg = 'recieve me';", new: "export const msg = 'receive me';" } }],
						inputTokens: 1200,
						completionTokens: 40,
						cachedTokens: 800,
					};
				}
				return { toolCalls: [{ id: 'f', name: 'finish', input: { summary: 'fixed' } }], inputTokens: 1300, completionTokens: 10 };
			},
		} as ModelClient;
		const result = await runAgent({
			profile,
			host,
			mode: 'agent',
			userMessage: "Fix the typo 'recieve' in src/msg.ts",
			model,
			backoff: async () => {},
			harnessTools: true,
			approve: async () => true,
			maxTurns: 5,
			guards: OFF,
		});
		assert.equal(result.stopReason, 'finish');
		assert.ok(result.sessionId);
		const file = sessionMetricsPath('/work', result.sessionId!);
		const text = host.files.get(file);
		assert.ok(text, `missing metrics at ${file}; keys=${[...host.files.keys()].filter(k => k.includes('metrics')).join(',')}`);
		const lines = parseMetricsJsonl(text);
		assert.ok(lines.length >= 2, `expected ≥2 turns, got ${lines.length}`);
		assert.ok(lines.every(line => typeof line.modelMs === 'number'));
		assert.equal(lines[0]?.promptTokens, 1200);
		assert.equal(lines[0]?.cachedTokens, 800);
		const summary = summarizeMetrics(lines);
		assert.ok(summary.turns >= 2);
		assert.ok(summary.totalMs >= 0);
	});
});
