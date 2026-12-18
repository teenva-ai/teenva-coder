/**
 * Benchmark of the local knowledge engine. Not a unit test (the name does not end in `.test.ts`).
 *
 *   node --expose-gc --experimental-strip-types test/knowledge-bench.ts            # print the numbers
 *   node --expose-gc --experimental-strip-types test/knowledge-bench.ts --assert   # exit 1 when a target is missed
 *
 * Targets (K4a brief): pack load <= 15 ms, query p95 <= 2 ms, digest <= 1 ms, resident <= 3 MB.
 * The queries are the 943 engine runs of the parity fixture (real queries, stacks, modes), so the numbers are for
 * realistic traffic, not for one easy query. Memory is the retained heap after the load, measured with forced GCs.
 */

import { readFileSync } from 'node:fs';
import { loadBundledPack, setBundledPack } from '../src/knowledge/bundled.ts';
import { KnowledgeEngine } from '../src/knowledge/engine.ts';
import { applyLayers, parseLayerSources } from '../src/knowledge/layers.ts';
import { loadPackText } from '../src/knowledge/pack.ts';
import { createKnowledgeService } from '../src/knowledge/service.ts';

interface Case { query: string; mode: 'push' | 'pull'; options: { stack?: unknown; active_paths?: string[]; phase?: string; exclude_ids?: string[] } }
const fixture = JSON.parse(readFileSync(new URL('./fixtures/knowledge-parity.json', import.meta.url), 'utf8')) as { cases: Case[]; digests: { stack: unknown; budget: number }[] };
const coreText = readFileSync(new URL('../src/knowledge/pack.json', import.meta.url), 'utf8');

const gc = (globalThis as { gc?: () => void }).gc;

function percentile(sorted: number[], p: number): number {
	return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

function stats(samples: number[]) {
	const sorted = [...samples].sort((a, b) => a - b);
	return { n: sorted.length, mean: sorted.reduce((a, b) => a + b, 0) / sorted.length, p50: percentile(sorted, 0.5), p95: percentile(sorted, 0.95), p99: percentile(sorted, 0.99), max: sorted[sorted.length - 1] };
}

const fmt = (ms: number) => `${ms.toFixed(3)} ms`;
const rows: { name: string; value: string; target: string; ok: boolean }[] = [];

function report(name: string, value: number, unit: string, limit: number, digits = 2): void {
	rows.push({ name, value: `${value.toFixed(digits)} ${unit}`, target: `<= ${limit} ${unit}`, ok: value <= limit });
}

// -- load ------------------------------------------------------------------------------------------------------
setBundledPack(JSON.parse(coreText));
const loadSamples: number[] = [];
const parseSamples: number[] = [];
for (let i = 0; i < 15; i++) {
	const t0 = performance.now();
	const parsed = JSON.parse(coreText);
	const t1 = performance.now();
	setBundledPack(parsed);
	const loaded = loadBundledPack();
	const t2 = performance.now();
	if (!loaded.pack) {
		throw new Error(`bundled pack did not load: ${loaded.problems.join('; ')}`);
	}
	parseSamples.push(t1 - t0);
	loadSamples.push(t2 - t0);
}
const load = stats(loadSamples.slice(3));   // the first runs warm the JIT; a real start is the first run, reported below
const coldLoad = loadSamples[0];
const parse = stats(parseSamples.slice(3));

// -- memory ----------------------------------------------------------------------------------------------------
function heap(): number {
	gc?.(); gc?.();
	return process.memoryUsage().heapUsed;
}
let memoryMb = Number.NaN;
if (gc) {
	setBundledPack(undefined);
	const before = heap();
	const keep = loadPackText(coreText).pack!;
	const after = heap();
	memoryMb = (after - before) / 1024 / 1024;
	void keep.n;
}

// -- queries ---------------------------------------------------------------------------------------------------
setBundledPack(JSON.parse(coreText));
const pack = loadBundledPack().pack!;
const engine = new KnowledgeEngine(pack);
const run = (c: Case) => engine.query(c.query, {
	stack: c.options.stack as never, activePaths: c.options.active_paths, phase: c.options.phase, mode: c.mode, excludeIds: c.options.exclude_ids,
});
for (let i = 0; i < 2; i++) {
	fixture.cases.forEach(run);   // warm-up: JIT and the lazily decoded postings
}
const querySamples: number[] = [];
const coldSamples: number[] = [];
{
	// cold = the first time each term list is decoded, on a fresh pack
	const fresh = new KnowledgeEngine(loadPackText(coreText).pack!);
	for (const c of fixture.cases) {
		const t0 = performance.now();
		fresh.query(c.query, { stack: c.options.stack as never, activePaths: c.options.active_paths, phase: c.options.phase, mode: c.mode, excludeIds: c.options.exclude_ids });
		coldSamples.push(performance.now() - t0);
	}
}
for (let round = 0; round < 5; round++) {
	for (const c of fixture.cases) {
		const t0 = performance.now();
		run(c);
		querySamples.push(performance.now() - t0);
	}
}
const query = stats(querySamples);
const cold = stats(coldSamples);

// -- digest ----------------------------------------------------------------------------------------------------
const digestCold: number[] = [];
const digestWarm: number[] = [];
for (const d of fixture.digests) {
	const fresh = new KnowledgeEngine(pack);   // empty digest cache
	const t0 = performance.now();
	fresh.digest(d.stack as never, d.budget);
	digestCold.push(performance.now() - t0);
	const t1 = performance.now();
	fresh.digest(d.stack as never, d.budget);
	digestWarm.push(performance.now() - t1);
}
const dCold = stats(digestCold);
const dWarm = stats(digestWarm);

// -- layers and service ----------------------------------------------------------------------------------------
const layerText = JSON.stringify({ rules: Array.from({ length: 50 }, (_, i) => ({
	id: `PRJ-BNCH-${String(i + 1).padStart(3, '0')}`, title: `Bench rule ${i}`, rule: `Always route the frobnicate widgets call number ${i} through the house helper.`,
	level: 'should', severity: 'warn', concern: `team.bench-${i}`, triggers: [`frobnicate widgets ${i}`], topics: ['api'],
})), disable: ['DS-PAT-015'] });
const layerParsed = parseLayerSources([{ layer: 'project', file: 'bench.json', text: layerText }]);
const layerSamples: number[] = [];
for (let i = 0; i < 10; i++) {
	const t0 = performance.now();
	applyLayers(pack, layerParsed);
	layerSamples.push(performance.now() - t0);
}
const layers = stats(layerSamples.slice(2));

const service = createKnowledgeService({ pack });
service.setLayerSources([{ layer: 'project', file: 'bench.json', text: layerText }]);
const layered = new KnowledgeEngine(applyLayers(pack, layerParsed).pack);
const layeredSamples: number[] = [];
for (let round = 0; round < 3; round++) {
	for (const c of fixture.cases) {
		const t0 = performance.now();
		layered.query(c.query, { stack: c.options.stack as never, mode: c.mode });
		layeredSamples.push(performance.now() - t0);
	}
}
const layeredQuery = stats(layeredSamples);

const asyncSamples: number[] = [];
const noBackend = createKnowledgeService({ pack });
for (const c of fixture.cases.slice(0, 300)) {
	const t0 = performance.now();
	await noBackend.query({ query: c.query, mode: c.mode, stack: c.options.stack as never });
	asyncSamples.push(performance.now() - t0);
}
const serviceQuery = stats(asyncSamples);

// -- report ----------------------------------------------------------------------------------------------------
report('pack load, steady state (parse + build, mean)', load.mean, 'ms', 15);
report('pack load, first run in the process', coldLoad, 'ms', 15);
report('query p95 (943 real queries x 5, warm)', query.p95, 'ms', 2, 3);
report('digest, first call per (stack, budget)', dCold.p95, 'ms', 1, 3);
report('digest, repeat call (cached)', dWarm.p95, 'ms', 1, 3);
if (Number.isFinite(memoryMb)) {
	report('retained heap after load', memoryMb, 'MB', 3);
}

console.log('\nKnowledge engine benchmark');
console.log(`  pack: ${pack.n} rules, ${(coreText.length / 1024).toFixed(1)} KB core, hash ${pack.packHash.slice(0, 12)}`);
console.log(`  node ${process.version}, ${process.platform}/${process.arch}\n`);
for (const r of rows) {
	console.log(`  ${r.ok ? 'ok  ' : 'MISS'} ${r.name.padEnd(52)} ${r.value.padStart(12)}   target ${r.target}`);
}
console.log('\nDetail');
console.log(`  load            JSON.parse ${fmt(parse.mean)} of ${fmt(load.mean)}; first run ${fmt(coldLoad)}; p95 ${fmt(load.p95)}`);
console.log(`  query (warm)    mean ${fmt(query.mean)}  p50 ${fmt(query.p50)}  p95 ${fmt(query.p95)}  p99 ${fmt(query.p99)}  max ${fmt(query.max)}  (n=${query.n})`);
console.log(`  query (cold)    mean ${fmt(cold.mean)}  p50 ${fmt(cold.p50)}  p95 ${fmt(cold.p95)}  max ${fmt(cold.max)}  (first pass on a fresh pack, postings decoded on demand)`);
console.log(`  digest          cold mean ${fmt(dCold.mean)} p95 ${fmt(dCold.p95)} max ${fmt(dCold.max)}; cached p95 ${fmt(dWarm.p95)}`);
console.log(`  layers          applyLayers with 50 added rules + 1 disable: mean ${fmt(layers.mean)} p95 ${fmt(layers.p95)}`);
console.log(`  layered query   mean ${fmt(layeredQuery.mean)}  p95 ${fmt(layeredQuery.p95)}`);
console.log(`  service.query   no backend: mean ${fmt(serviceQuery.mean)}  p95 ${fmt(serviceQuery.p95)} (includes the result cache and stack resolution)`);
if (!gc) {
	console.log('  memory          not measured: run with --expose-gc');
}

if (process.argv.includes('--assert') && rows.some(r => !r.ok)) {
	process.exit(1);
}
