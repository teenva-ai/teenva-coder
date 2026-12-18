import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { bestPracticesTool, PACK_REQUIRED } from '../src/best-practices-tool.ts';
import {
	cardProblem,
	loadCardsFile,
	parseCards,
	searchCards,
	type KnowledgeCardRecord,
} from '../src/knowledge/index.ts';
import { currentKnowledgeService, setKnowledgeService as setProviderService } from '../src/knowledge/provider.ts';
import { createKnowledgeService } from '../src/knowledge/service.ts';
import type { TeenvaHost } from '../src/types.ts';

const FIXTURE = new URL('./fixtures/cards.fixture.json', import.meta.url);
const PACK = new URL('../src/knowledge/pack.json', import.meta.url);
const fixture = loadCardsFile(FIXTURE.pathname);

const host = { workspaceRoot: process.cwd() } as TeenvaHost;

test('fixture loads and every card validates (legacy schema helpers)', () => {
	assert.equal(fixture.length, 12);
	assert.equal(parseCards(JSON.parse(readFileSync(FIXTURE, 'utf8'))).rejected.length, 0);
});

test('validator rejects bad cards', () => {
	const good = fixture[0];
	assert.equal(cardProblem(good), undefined);
	const bad: unknown[] = [
		null,
		'x',
		{ ...good, id: '' },
		{ ...good, id: 'has space' },
		{ ...good, topic: 'cooking' },
		{ ...good, title: '  ' },
		{ ...good, text: 'x'.repeat(1201) },
		{ ...good, text: '' },
		{ ...good, tags: 'solid' },
		{ ...good, tags: [1] },
		{ ...good, source: '' },
		{ ...good, core: 'yes' },
	];
	for (const card of bad) {
		assert.notEqual(cardProblem(card), undefined, JSON.stringify(card)?.slice(0, 60));
	}
	const parsed = parseCards([good, { ...good, topic: 'nope', id: 'bad-1' }, good]);
	assert.equal(parsed.cards.length, 1);
	assert.equal(parsed.rejected.length, 2);
	assert.match(parsed.rejected.join(' '), /duplicate id/);
	assert.equal(parseCards({}).cards.length, 0);
	assert.deepEqual(loadCardsFile('/nonexistent/cards.json'), []);
});

function topId(cards: readonly KnowledgeCardRecord[], query: string): string | undefined {
	return searchCards(cards, query, { limit: 3 })[0]?.card.id;
}

test('legacy local card ranker still finds fixture cards (not the agent path)', () => {
	assert.equal(topId(fixture, 'class does too many things'), 'solid-srp-01');
	assert.equal(topId(fixture, 'n+1 queries loop database'), 'perf-n1-01');
	assert.equal(topId(fixture, 'sql injection string concatenation'), 'sec-sqli-01');
});

test('bundled pack loads and answers agent knowledge queries', { skip: !existsSync(PACK) }, async () => {
	const service = createKnowledgeService();
	assert.equal(service.hasPack(), true);
	const result = await service.query({
		query: 'sql injection string concatenation',
		mode: 'pull',
		limit: 3,
		tokenBudget: 450,
	});
	assert.match(result.text, /\[SEC-INJ-/);
	assert.ok(result.rules.length >= 1);
});

test('best_practices is pack-only: clear error when the pack is missing', async () => {
	const previous = currentKnowledgeService();
	try {
		const service = createKnowledgeService({ loadBundled: false, packProblems: ['bundled pack missing'] });
		setProviderService(service);
		assert.equal(service.hasPack(), false);
		const out = await bestPracticesTool({ query: 'n+1 queries loop database' }, host);
		assert.equal(out.success, true);
		assert.equal(out.output, PACK_REQUIRED);
		assert.doesNotMatch(String(out.output), /perf-n1-01|solid-srp/);
	} finally {
		setProviderService(previous);
	}
});

test('best_practices answers from the pack when loaded', { skip: !existsSync(PACK) }, async () => {
	const previous = currentKnowledgeService();
	try {
		const service = createKnowledgeService();
		setProviderService(service);
		const out = await bestPracticesTool({ query: 'sql injection string concatenation' }, host);
		assert.equal(out.success, true);
		assert.match(String(out.output), /\[SEC-INJ-/);
		assert.match(String(out.output), /Project conventions override/);
	} finally {
		setProviderService(previous);
	}
});
