import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EXPLORE_MAX_FOLLOW, EXPLORE_MAX_ROUNDS, exploreCode, mergeRankedHits, referencedIdentifiers, type ExploreDeps } from '../src/code-index/explore.ts';
import type { CodeIndexHit } from '../src/code-index/store.ts';

const sources: Record<string, string[]> = {
	'src/handler.ts': [
		'export function handleRequest(req: Request) {',
		'  const cfg = loadConfig(req);',
		'  return renderPage(cfg, buildSession(req));',
		'}',
	],
	'src/config.ts': [
		'export function loadConfig(req: Request) {',
		'  return parseSettings(readEnvFile(req));',
		'}',
	],
	'src/render.ts': ['export function renderPage(cfg: Config, session: Session) {', '  return template(cfg, session);', '}'],
	'src/session.ts': ['export function buildSession(req: Request) {', '  return { id: newSessionId() };', '}'],
	'src/settings.ts': ['export function parseSettings(text: string) {', '  return JSON.parse(text);', '}'],
	'src/env.ts': ['export function readEnvFile(req: Request) {', '  return "";', '}'],
	'src/ids.ts': ['export function newSessionId() {', '  return "x";', '}'],
	'src/other.ts': ['export function unrelatedThing() {}'],
};

function defHit(path: string, symbol: string, extra: Partial<CodeIndexHit> = {}): CodeIndexHit {
	return { path, symbol, startLine: 1, endLine: sources[path].length, text: symbol, lane: 'symbol', score: 1, ...extra };
}

function makeDeps(log: { retrieve: string[]; define: string[] } = { retrieve: [], define: [] }): ExploreDeps {
	const table: Record<string, CodeIndexHit> = {
		handleRequest: defHit('src/handler.ts', 'handleRequest'),
		loadConfig: defHit('src/config.ts', 'loadConfig'),
		renderPage: defHit('src/render.ts', 'renderPage'),
		buildSession: defHit('src/session.ts', 'buildSession'),
		parseSettings: defHit('src/settings.ts', 'parseSettings'),
		readEnvFile: defHit('src/env.ts', 'readEnvFile'),
		newSessionId: defHit('src/ids.ts', 'newSessionId'),
	};
	return {
		retrieve(query) {
			log.retrieve.push(query);
			if (/request/i.test(query)) {
				return [table.handleRequest, defHit('src/other.ts', 'unrelatedThing', { score: 0.2 })];
			}
			return [];
		},
		define(name) {
			log.define.push(name);
			const found = table[name];
			return found ? [found] : [];
		},
		readSpan(path, start, end) {
			return sources[path]?.slice(start - 1, end).join('\n');
		},
	};
}

describe('referencedIdentifiers', () => {
	it('keeps project-looking names, drops language words and excluded names, ranks by frequency', () => {
		const text = 'const loadConfig = parseSettings(readEnvFile()); parseSettings(again); return Promise.resolve(my_value);';
		const ids = referencedIdentifiers(text, new Set(['loadconfig']));
		assert.equal(ids[0], 'parseSettings');
		assert.deepEqual([...ids].sort(), ['my_value', 'parseSettings', 'readEnvFile']);
		assert.ok(!ids.includes('Promise'));
		assert.ok(!ids.includes('const'));
		assert.ok(!ids.includes('again'));
	});
});

describe('mergeRankedHits', () => {
	it('dedups by span and keeps the earlier list first', () => {
		const a = defHit('src/config.ts', 'loadConfig');
		const b = defHit('src/render.ts', 'renderPage');
		const merged = mergeRankedHits([[a], [b, { ...a }]]);
		assert.deepEqual(merged.map(hit => hit.symbol), ['loadConfig', 'renderPage']);
	});
});

describe('exploreCode', () => {
	it('follows referenced symbols for at most two rounds and three symbols per round', async () => {
		const log = { retrieve: [] as string[], define: [] as string[] };
		const result = await exploreCode({ question: 'how does the request handler work' }, makeDeps(log));
		assert.equal(result.rounds, 2);
		assert.ok(EXPLORE_MAX_ROUNDS === 2 && EXPLORE_MAX_FOLLOW === 3);
		// Round one reaches loadConfig, renderPage, buildSession; round two reaches what those use.
		assert.deepEqual(result.followed.slice(0, 3).sort(), ['buildSession', 'loadConfig', 'renderPage']);
		assert.ok(result.followed.length <= 6);
		assert.match(result.text, /### src\/config\.ts/);
		assert.match(result.text, /### src\/settings\.ts/);
		assert.match(result.text, /Followed: /);
		assert.equal(log.retrieve.length, 1, 'one question retrieval, definitions come from define()');
	});

	it('shares one budget across rounds', async () => {
		const result = await exploreCode({ question: 'how does the request handler work', tokenBudget: 500 }, makeDeps());
		assert.ok(result.tokens <= 500, `used ${result.tokens}`);
	});

	it('does not look up a symbol twice and stops when nothing new resolves', async () => {
		const log = { retrieve: [] as string[], define: [] as string[] };
		await exploreCode({ question: 'request handler' }, makeDeps(log));
		const lower = log.define.map(name => name.toLowerCase());
		assert.equal(new Set(lower).size, lower.length);
	});

	it('honours follow symbols from the model and puts them in the first round', async () => {
		const log = { retrieve: [] as string[], define: [] as string[] };
		const result = await exploreCode({ question: '', follow: ['parseSettings'] }, makeDeps(log));
		assert.equal(result.followed[0], 'parseSettings');
		assert.match(result.text, /### src\/settings\.ts/);
		assert.equal(log.retrieve.length, 0);
	});

	it('lists unexplored files under Next steps', async () => {
		const result = await exploreCode({ question: 'request handler', tokenBudget: 650 }, makeDeps());
		assert.match(result.text, /Next steps:/);
		assert.ok(result.nextSteps.length >= 1 && result.nextSteps.length <= 5);
		assert.ok(result.nextSteps.some(step => step.includes('src/other.ts') || step.includes('explore_code')));
	});

	it('returns an answer even when nothing is found', async () => {
		const result = await exploreCode({ question: 'zzz' }, makeDeps());
		assert.equal(result.rounds, 0);
		assert.equal(result.pack.snippets.length, 0);
	});
});
