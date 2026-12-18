import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { loadBundledPack } from '../src/knowledge/bundled.ts';
import { KnowledgeEngine } from '../src/knowledge/engine.ts';
import { loadPack } from '../src/knowledge/pack.ts';
import {
	DEFAULT_TOKENIZER, classify, globMatch, isChoreIntent, normalizeError, stem,
} from '../src/knowledge/tokenizer.ts';

interface Golden {
	tokenize: { input: string; tokens: string[] }[];
	tokenize_camel: { input: string; tokens: string[] }[];
	stem: { input: string; expected: string }[];
	normalize_error: { input: string; expected: string }[];
	classify: { input: string; expected: string }[];
	glob: { pattern: string; path: string; expected: boolean }[];
}

const golden = JSON.parse(readFileSync(new URL('./fixtures/knowledge-tokenizer-vectors.json', import.meta.url), 'utf8')) as Golden;

test('golden tokenizer vectors: 135 of 135', () => {
	const total = golden.tokenize.length + golden.tokenize_camel.length + golden.stem.length + golden.normalize_error.length + golden.classify.length + golden.glob.length;
	assert.equal(total, 135);
	for (const v of golden.tokenize) {
		assert.deepEqual(DEFAULT_TOKENIZER.tokenize(v.input), v.tokens, `tokenize ${JSON.stringify(v.input)}`);
	}
	for (const v of golden.tokenize_camel) {
		assert.deepEqual(DEFAULT_TOKENIZER.tokenize(v.input, true), v.tokens, `camel ${JSON.stringify(v.input)}`);
	}
	for (const v of golden.stem) {
		assert.equal(stem(v.input), v.expected, `stem ${v.input}`);
	}
	for (const v of golden.normalize_error) {
		assert.equal(normalizeError(v.input), v.expected, `normalize_error ${JSON.stringify(v.input)}`);
	}
	for (const v of golden.classify) {
		assert.equal(classify(v.input), v.expected, `classify ${JSON.stringify(v.input)}`);
	}
	for (const v of golden.glob) {
		assert.equal(globMatch(v.pattern, v.path), v.expected, `glob ${v.pattern} ~ ${v.path}`);
	}
});

test('the pack loader builds the bundled pack and never throws on bad input', () => {
	const loaded = loadBundledPack();
	assert.deepEqual(loaded.problems, []);
	assert.ok(loaded.pack && loaded.pack.n >= 700);
	for (const bad of [undefined, null, 3, 'x', [], {}, { format: 1 }, { layout: 'editor', ids: [] }, { layout: 'editor', ids: ['A'], format: 1 }]) {
		const r = loadPack(bad);
		assert.equal(r.pack, undefined);
		assert.ok(r.problems.length > 0);
	}
});

test('a pack with a newer format is refused, unknown keys are tolerated', () => {
	const raw = JSON.parse(readFileSync(new URL('../src/knowledge/pack.json', import.meta.url), 'utf8'));
	const newer = loadPack({ ...raw, format: 2 });
	assert.equal(newer.pack, undefined);
	assert.match(newer.problems[0], /newer than this editor supports/);
	const extra = loadPack({ ...raw, somethingNew: { a: 1 }, vectors: { rows: 3 } });
	assert.ok(extra.pack);
});

const engine = new KnowledgeEngine(loadBundledPack().pack!);

test('classifier: ids, errors, concepts, smells, tasks (with known ids)', () => {
	assert.equal(classify('SEC-INJ-001', id => engine.known(id)), 'id');
	assert.equal(classify('tell me about XYZ-ABC-999', id => engine.known(id)), 'task');
	assert.equal(classify("TypeError: Cannot read properties of undefined (reading 'map')"), 'error');
	assert.equal(classify('what is an idempotency key'), 'concept');
	assert.equal(classify('this class does too many things'), 'smell');
	assert.equal(classify('add login rate limiting to my FastAPI app'), 'task');
});

test('id lookup follows redirects and returns the successor', () => {
	const res = engine.query('ARC-LB-004', { mode: 'pull' });
	assert.equal(res.classification, 'id');
	assert.equal(res.hits[0].id, 'SEC-RATE-002');
	assert.equal(res.hits[0].redirectedFrom, 'ARC-LB-004');
	assert.equal(engine.get('arc-lb-004')?.id, 'SEC-RATE-002');
	assert.equal(engine.get('arc-lb-004')?.redirectedFrom, 'ARC-LB-004');
	assert.equal(engine.get('NOPE-000-001'), undefined);
});

test('applicability: a framework rule never reaches another stack, error class filters on language only', () => {
	const py = engine.query('how do I stop sql injection with string concatenation', { stack: { languages: ['python'] }, mode: 'pull', limit: 10 });
	const rules = py.hits.map(h => engine.get(h.id)!);
	assert.ok(rules.length > 0);
	for (const r of rules) {
		if (r.applies.languages) {
			assert.ok(r.applies.languages.includes('python'), `${r.id} is scoped to ${r.applies.languages}`);
		}
	}
	const dj = engine.query('Traceback (most recent call last):\n  File "x.py", line 1\nDeadlockDetected: deadlock detected', { stack: { languages: ['python'], frameworks: ['react'] }, mode: 'pull' });
	assert.equal(dj.classification, 'error');
	assert.ok(dj.hits.length > 0);
});

test('push mode is gated, pull mode is not, nothing matches gibberish', () => {
	const gibberish = engine.query('zzqx wvut blorp', { mode: 'push' });
	assert.equal(gibberish.hits.length, 0);
	assert.equal(gibberish.text, '');
	const negative = engine.query('rename this variable to be clearer', { mode: 'push' });
	assert.equal(negative.hits.length, 0);
	assert.equal(negative.gated, true);
	assert.equal(negative.gate.reason, 'low-confidence');
	const pull = engine.query('rename this variable to be clearer', { mode: 'pull' });
	assert.ok(pull.hits.length > 0);
	assert.equal(pull.gate.reason, 'pull');
});

test('push applies collapse_rel to ranks 2+; pull keeps the full collapsed list', () => {
	const q = 'add login rate limiting to my FastAPI app';
	const stack = { languages: ['python'], frameworks: ['fastapi'] };
	const pull = engine.query(q, { stack, mode: 'pull', limit: 5 });
	const push = engine.query(q, { stack, mode: 'push', limit: 5, gate: false });
	assert.ok(pull.hits.length >= 3, `pull should keep weak secondary hits, got ${pull.hits.length}`);
	assert.ok(push.hits.length < pull.hits.length, `push ${push.hits.length} should be stricter than pull ${pull.hits.length}`);
	assert.equal(push.hits[0].id, pull.hits[0].id);
	const top = pull.hits[0].score;
	const rel = Number(engine.pack.params.collapse_rel ?? 0.55);
	for (const h of push.hits) {
		assert.ok(h.score >= top * rel - 1e-9, `${h.id} score ${h.score} below ${rel} of top`);
	}
	const cut = pull.hits.filter(h => h.score < top * rel);
	assert.ok(cut.length > 0, 'fixture query must have at least one pull hit below collapse_rel');
	for (const h of cut) {
		assert.ok(!push.hits.some(p => p.id === h.id), `${h.id} should be cut in push`);
	}
});

test('exclude ids, topics and token budget are honoured', () => {
	const base = engine.query('add login rate limiting to my FastAPI app', { stack: { languages: ['python'], frameworks: ['fastapi'] }, mode: 'pull' });
	assert.equal(base.hits[0].id, 'SEC-RATE-001');
	const ex = engine.query('add login rate limiting to my FastAPI app', { stack: { languages: ['python'], frameworks: ['fastapi'] }, mode: 'pull', excludeIds: ['sec-rate-001'] });
	assert.ok(!ex.hits.some(h => h.id === 'SEC-RATE-001'));
	const small = engine.query('add login rate limiting to my FastAPI app', { mode: 'pull', tokenBudget: 90 });
	assert.ok(small.tokens <= 90, `tokens ${small.tokens}`);
	const topic = engine.query('login rate limiting brute force', { mode: 'pull', topics: ['testing'] });
	for (const h of topic.hits) {
		assert.ok(engine.get(h.id)!.topics.includes('testing'));
	}
});

test('rendering: compact line, severity order, detail expands the top rule from the lazy detail file', () => {
	const res = engine.query('Bind values with the driver parameterised sql', { mode: 'pull', limit: 3 });
	assert.match(res.text.split('\n')[0], /^\[[A-Z0-9-]+\] (MUST|SHOULD|MAY) \((block|warn|hint)\): /);
	const detail = engine.query('SEC-INJ-001', { detail: true, mode: 'pull' });
	assert.match(detail.text, /\n {2}why: /);
	assert.match(detail.text, /\n {2}good: /);
});

test('digest: precomputed, stack aware, under budget and under 1 ms once warm', () => {
	const d = engine.digest({ languages: ['python'], frameworks: ['fastapi'] }, 700);
	assert.ok(d.tokens <= 700 && d.hits.length >= 8);
	assert.ok(d.hits.every(h => !!h.id));
	const small = engine.digest({ languages: ['python'] }, 250);
	assert.ok(small.tokens <= 250);
	const again = engine.digest({ languages: ['python'], frameworks: ['fastapi'] }, 700);
	assert.deepEqual(again.ruleIds, d.ruleIds);
	assert.ok(again.tookMs < 1, `warm digest ${again.tookMs} ms`);
});

test('forFile and mustRules scope by glob, language and exclusions', () => {
	const rules = engine.rulesForFile('src/components/Button.tsx', { languages: ['typescript'], domains: ['web'] }, new Set(), 3, 300);
	assert.ok(rules.length > 0 && rules.length <= 3);
	const none = engine.rulesForFile('src/components/Button.tsx', { languages: ['typescript'], domains: ['web'] }, new Set(rules.map(i => engine.pack.ids[i])), 3, 300);
	assert.ok(none.every(i => !rules.includes(i)));
	const must = engine.mustRules(['app/auth.py'], { languages: ['python'] }, 20);
	assert.ok(must.length > 0 && must.length <= 20);
	assert.ok(must.every(i => engine.pack.level[i] === 0));
	assert.equal(engine.pack.severity[must[0]], 0, 'block severity comes first');
});

test('forFile attaches language-only rules by the file language, not the project stack', () => {
	const stack = { languages: ['python', 'typescript'], frameworks: [], domains: [] };
	const py = engine.rulesForFile('app/service.py', stack, new Set(), 3, 400);
	assert.ok(py.length > 0, 'a Python file gets Python rules');
	assert.ok(py.every(i => engine.pack.scopeLanguages[i].length === 0 || engine.pack.scopeLanguages[i].includes('python') || engine.pack.hasGlob[i]));
	const ts = engine.rulesForFile('src/client.ts', stack, new Set(), 3, 400);
	assert.ok(ts.every(i => !(engine.pack.scopeLanguages[i].length > 0 && engine.pack.scopeLanguages[i].every(l => l === 'python') && !engine.pack.hasGlob[i])), 'a .ts file never gets a Python-only rule');
});

test('chore intent: a leading mechanical verb after fillers, from the pack vocabulary (K5d)', () => {
	const pack = loadBundledPack().pack;
	assert.ok(pack);
	const chore = pack.vocab.chore;
	assert.ok(chore.verbs.size > 20 && chore.fillers.size > 5, 'the bundled pack carries the chore lexicon');
	const w = (t: string) => DEFAULT_TOKENIZER.words(t);
	assert.equal(isChoreIntent(w('please rename the file'), chore), true);
	assert.equal(isChoreIntent(w('can you git stash my changes'), chore), true);
	assert.equal(isChoreIntent(w('the list endpoint has no pagination'), chore), false);
	assert.equal(isChoreIntent(w('should I commit my .env file'), chore), false);
	assert.equal(isChoreIntent([], chore), false);
	assert.equal(isChoreIntent(w('install it'), undefined), false);
});
