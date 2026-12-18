import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { loadBundledPack } from '../src/knowledge/bundled.ts';
import { KnowledgeEngine } from '../src/knowledge/engine.ts';

interface Snapshot { class: string; gate: { passed: boolean; reason: string }; top?: { id: string; score: number; lane: string }[]; ids?: string[]; text_hash?: string; tokens?: number }
interface Case {
	set: string; id?: string; query: string; mode: 'push' | 'pull';
	options: { stack?: unknown; active_paths?: string[]; phase?: string; exclude_ids?: string[] };
	wide: Snapshot; default: (Snapshot & { text_hash: string }) | null;
}
interface Fixture { pack_hash: string; cases: Case[]; digests: { stack: unknown; budget: number; ids: string[]; tokens: number; text_hash: string }[] }

const fixture = JSON.parse(readFileSync(new URL('./fixtures/knowledge-parity.json', import.meta.url), 'utf8')) as Fixture;
const loaded = loadBundledPack();
const engine = new KnowledgeEngine(loaded.pack!);
const hash = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);

test('the fixture was exported from the bundled pack', () => {
	assert.equal(fixture.pack_hash, loaded.pack!.packHash);
	assert.ok(fixture.cases.length > 900);
});

test('parity with the Python engine: ids, scores, lanes, class and gate on every case', () => {
	const sets = new Map<string, { n: number; top1: number; top5: number; gate: number; text: number }>();
	const problems: string[] = [];
	for (const c of fixture.cases) {
		const opts = { stack: c.options.stack as never, activePaths: c.options.active_paths, phase: c.options.phase, mode: c.mode, excludeIds: c.options.exclude_ids };
		const wide = engine.query(c.query, { ...opts, tokenBudget: 1_000_000, limit: 10 });
		const where = `${c.set}/${c.id ?? ''} [${c.mode}${c.options.exclude_ids ? ', exclude' : ''}] ${c.query.slice(0, 60)}`;
		const stat = sets.get(c.set) ?? { n: 0, top1: 0, top5: 0, gate: 0, text: 0 };
		sets.set(c.set, stat);
		stat.n++;
		if (wide.classification !== c.wide.class) {
			problems.push(`${where}: class ${wide.classification} != ${c.wide.class}`);
		}
		if (wide.gate.passed !== c.wide.gate.passed || wide.gate.reason !== c.wide.gate.reason) {
			problems.push(`${where}: gate ${JSON.stringify(wide.gate)} != ${JSON.stringify(c.wide.gate)}`);
		} else {
			stat.gate++;
		}
		const want = c.wide.top!;
		const got = wide.hits.slice(0, 10);
		const idsOk = got.length === want.length && want.slice(0, 5).every((w, i) => got[i].id === w.id);
		if (!idsOk) {
			problems.push(`${where}: ids ${got.slice(0, 5).map(h => h.id)} != ${want.slice(0, 5).map(w => w.id)}`);
		} else {
			stat.top5++;
			if (got.length === 0 || got[0].id === want[0].id) {
				stat.top1++;
			}
		}
		for (let i = 0; i < Math.min(got.length, want.length); i++) {
			if (Math.abs(got[i].score - want[i].score) > 1e-3) {
				problems.push(`${where}: score[${i}] ${got[i].score} != ${want[i].score}`);
			}
			if (i < 5 && idsOk && got[i].lane !== want[i].lane) {
				problems.push(`${where}: lane[${i}] ${got[i].lane} != ${want[i].lane}`);
			}
		}
		if (c.default) {
			const def = engine.query(c.query, { ...opts, tokenBudget: c.mode === 'push' ? 400 : 450 });
			if (hash(def.text) !== c.default.text_hash || def.tokens !== c.default.tokens || def.hits.map(h => h.id).join() !== c.default.ids!.join()) {
				problems.push(`${where}: default rendering differs (ids ${def.hits.map(h => h.id)} vs ${c.default.ids})`);
			} else {
				stat.text++;
			}
		}
	}
	const report = [...sets].map(([name, s]) => `${name}: n=${s.n} ids ${(100 * s.top5 / s.n).toFixed(1)}% gate ${(100 * s.gate / s.n).toFixed(1)}%`).join('; ');
	assert.deepEqual(problems.slice(0, 20), [], `${problems.length} discrepancies. ${report}`);
	if (process.env.KNOWLEDGE_PARITY_REPORT) {
		console.log(report);
	}
});

test('parity of the stack digest for 13 stacks at two budgets', () => {
	assert.ok(fixture.digests.length >= 20);
	for (const d of fixture.digests) {
		const got = engine.digest(d.stack as never, d.budget);
		assert.deepEqual(got.ruleIds, d.ids, `digest ${JSON.stringify(d.stack)} @${d.budget}`);
		assert.equal(got.tokens, d.tokens);
		assert.equal(hash(got.text), d.text_hash);
	}
});
