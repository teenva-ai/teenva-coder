/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { LanguageModelTextPart } from 'vscode';
import { BackendBoost } from '../../../../../../teenva-agent/src/backend-boost.ts';
import { createKnowledgeService, setKnowledgeService } from '../../../../../../teenva-agent/src/knowledge/service.ts';
import { ToolRegistry } from '../../tools/common/toolsRegistry';
import { resetKnowledgePackForTests, resetWorkspaceStackCache } from '../knowledgePack';
import { capKnowledgeText, KNOWLEDGE_TOOL_CHAR_CAP, KNOWLEDGE_TOOL_FOOTER, PACK_REQUIRED, setKnowledgeBoostProvider } from './knowledgeTool';

async function run(input: Record<string, unknown>): Promise<string> {
	const Tool = ToolRegistry.getTools().find(tool => (tool.toolName as string) === 'best_practices');
	if (!Tool) {
		throw new Error('best_practices is not registered');
	}
	const result = await (new Tool() as unknown as { invoke(options: unknown, token: unknown): Promise<unknown> }).invoke({ input }, undefined);
	return (result as { content: unknown[] }).content.map(part => part instanceof LanguageModelTextPart ? part.value : '').join('');
}

interface Seen { path: string; body: unknown }

/** A fake server: `answers` maps a path to a JSON body or to a number (an HTTP error status). */
function stubBoost(answers: Record<string, unknown>, seen: Seen[] = []): BackendBoost {
	const remote = {
		baseUrl: 'https://example.invalid/api/v1',
		fetchImpl: async (url: string, init?: RequestInit) => {
			const path = new URL(url).pathname.replace('/api/v1', '');
			seen.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
			if (path.endsWith('/capabilities')) {
				return new Response(JSON.stringify({ features: { knowledge: true } }), { status: 200 });
			}
			const answer = answers[path];
			return typeof answer === 'number' || answer === undefined
				? new Response('boom', { status: typeof answer === 'number' ? answer : 500 })
				: new Response(JSON.stringify(answer), { status: 200 });
		},
	};
	return new BackendBoost(async () => remote as never);
}

beforeEach(() => {
	setKnowledgeService(undefined);
	resetKnowledgePackForTests();
	resetWorkspaceStackCache();
});

afterEach(() => {
	setKnowledgeBoostProvider(() => undefined);
	setKnowledgeService(undefined);
});

describe('best_practices tool (knowledge pack)', () => {
	test('is registered and answers from the bundled pack with no backend', async () => {
		const text = await run({ query: 'sql injection string concatenation in a query' });
		expect(text).toContain('[SEC-INJ-001]');
		expect(text).toMatch(/\] MUST \(block\):/);
		expect(text.endsWith(KNOWLEDGE_TOOL_FOOTER)).toBe(true);
		expect(text.length).toBeLessThanOrEqual(KNOWLEDGE_TOOL_CHAR_CAP);
	});

	test('the footer reminds the model to cite ids and that project conventions win', () => {
		expect(KNOWLEDGE_TOOL_FOOTER).toBe('Project conventions override rules marked defer-to-project; cite the rule id when you rely on it.');
	});

	test('looks a rule up by id with its why, good and bad', async () => {
		const text = await run({ id: 'sec-inj-001' });
		expect(text).toContain('[SEC-INJ-001] MUST (block):');
		expect(text).toMatch(/\n {2}why: /);
		expect(text).toMatch(/\n {2}good: /);
		expect(text.length).toBeLessThanOrEqual(KNOWLEDGE_TOOL_CHAR_CAP);
		expect(await run({ id: 'NOPE-NOPE-999' })).toMatch(/No rule with the id NOPE-NOPE-999/);
	});

	test('honours topics (pack and v1 names), the legacy topic, phase and limit', async () => {
		const security = await run({ query: 'validate user input before use', topics: ['security'] });
		expect(security).toMatch(/\[(SEC|AUTH)-/);
		const legacy = await run({ query: 'queries database injection', topic: 'security' });
		expect(legacy).toContain('[SEC-INJ-');
		const one = await run({ query: 'validate user input before use', limit: 1 });
		expect(one.split('\n').filter(line => line.startsWith('['))).toHaveLength(1);
		const many = await run({ query: 'validate user input before use', limit: 8 });
		expect(many.split('\n').filter(line => line.startsWith('[')).length).toBeGreaterThan(1);
		expect(await run({ query: 'sql injection', phase: 'nonsense', topics: ['not-a-topic'] })).toContain('[SEC-INJ-');
	});

	test('detail adds why, good and bad of the top rule', async () => {
		const plain = await run({ query: 'sql injection string concatenation', limit: 2 });
		expect(plain).not.toMatch(/\n {2}why:/);
		const detailed = await run({ query: 'sql injection string concatenation', limit: 2, detail: true });
		expect(detailed).toMatch(/\n {2}why:/);
		expect(detailed.length).toBeLessThanOrEqual(KNOWLEDGE_TOOL_CHAR_CAP);
	});

	test('says so when nothing matches, and asks for a query when there is none', async () => {
		expect(await run({ query: 'zzzqqq xxyyzz nothing at all' })).toMatch(/No matching rule|^\[/);
		expect(await run({ query: '  ' })).toMatch(/needs a query/);
		expect(await run({})).toMatch(/needs a query/);
	});

	test('prefers the backend within the time cap, merged with the local answer rules, and falls back when it fails', async () => {
		const seen: Seen[] = [];
		const server = {
			text: '[SRV-TST-001] MUST (block): the server rule', classification: 'task', gate: { passed: true, reason: 'pull' }, pack_hash: 'srv',
			rules: [{ id: 'SRV-TST-001', level: 'must', severity: 'block', score: 3, lane: 'bm25' }],
		};
		setKnowledgeBoostProvider(() => stubBoost({ '/agent-tools/knowledge/search': server }, seen));
		const fromServer = await run({ query: 'class does too many things' });
		expect(fromServer).toContain('[SRV-TST-001]');
		expect(seen.some(s => s.path.endsWith('/knowledge/search'))).toBe(true);
		setKnowledgeService(undefined);
		resetKnowledgePackForTests();
		setKnowledgeBoostProvider(() => stubBoost({}));
		const fallback = await run({ query: 'sql injection string concatenation' });
		expect(fallback).toContain('[SEC-INJ-001]');
		expect(fallback).not.toContain('SRV-TST-001');
	});

	test('a user or project layer rule is part of the answer', async () => {
		const { getKnowledgeService } = await import('../../../../../../teenva-agent/src/knowledge/service.ts');
		const { ensureKnowledgePack } = await import('../knowledgePack');
		await ensureKnowledgePack();
		getKnowledgeService().setLayerSources([{
			layer: 'project', file: '.teenva/knowledge/house.json', text: JSON.stringify({ rules: [{
				id: 'PRJ-API-001', title: 'House retry helper', rule: 'Every call that frobnicates widgets must go through retryWithBackoff().', level: 'must', severity: 'warn',
				concern: 'team.frobnication', triggers: ['frobnicate widgets'],
			}] }),
		}]);
		expect(await run({ query: 'how should I frobnicate widgets' })).toContain('[PRJ-API-001] MUST (warn):');
	});
});

describe('best_practices tool (pack required)', () => {
	test('returns a clear error when the pack could not be loaded', async () => {
		setKnowledgeService(createKnowledgeService({ loadBundled: false, packProblems: ['bundled pack missing'] }));
		const text = await run({ query: 'n+1 queries loop database' });
		expect(text).toBe(PACK_REQUIRED);
		expect(text).not.toMatch(/perf-n1-01|GUIDANCE|source:/);
	});
});

describe('capKnowledgeText', () => {
	test('keeps whole lines, always ends with the footer and never exceeds the cap', () => {
		const lines = Array.from({ length: 40 }, (_, i) => `[X-Y-${String(i).padStart(3, '0')}] SHOULD (warn): ${'word '.repeat(20)}`);
		const out = capKnowledgeText(lines.join('\n'));
		expect(out.length).toBeLessThanOrEqual(KNOWLEDGE_TOOL_CHAR_CAP);
		expect(out.endsWith(KNOWLEDGE_TOOL_FOOTER)).toBe(true);
		const body = out.slice(0, -KNOWLEDGE_TOOL_FOOTER.length - 1).split('\n');
		expect(body.every(line => lines.includes(line))).toBe(true);
	});

	test('cuts a single over-long line instead of returning only the footer', () => {
		const out = capKnowledgeText(`[A-B-001] MUST (block): ${'x'.repeat(5000)}`);
		expect(out.length).toBeLessThanOrEqual(KNOWLEDGE_TOOL_CHAR_CAP);
		expect(out).toContain('[A-B-001]');
		expect(out).toContain('…');
	});
});
