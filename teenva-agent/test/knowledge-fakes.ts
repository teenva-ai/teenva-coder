/**
 * An in-memory `KnowledgeService` for the K4b behaviour tests. No pack file, no network, no model: the rules are plain
 * objects, matching is by keyword and glob, and every call is recorded so a test can assert what the runtime asked.
 * The editor tests (vitest) import it too.
 */

import type {
	KnowledgeDetector,
	KnowledgeDigest,
	KnowledgeFileAttach,
	KnowledgeLevel,
	KnowledgeQuery,
	KnowledgeResult,
	KnowledgeRule,
	KnowledgeService,
	KnowledgeSeverity,
	KnowledgeStack,
	KnowledgeStatus,
} from '../src/knowledge/api.ts';
import { globMatch } from '../src/knowledge/detectors/run.ts';

export interface FakeRule {
	id: string;
	title: string;
	text: string;
	level?: KnowledgeLevel;
	severity?: KnowledgeSeverity;
	globs?: string[];
	/** Words of a task that make `query` return this rule. */
	triggers?: string[];
	/** Goes into the digest. */
	digest?: boolean;
	/** Applies by `mustRulesFor` (language or stack scope) but is never picked by the glob attach. */
	noAttach?: boolean;
}

export interface FakeServiceOptions {
	rules: FakeRule[];
	detectors?: KnowledgeDetector[];
	stack?: KnowledgeStack;
	/** When false, `query` always fails the confidence gate. Default true. */
	gatePasses?: boolean;
	/** Delay of `query` in ms, to test the wait cap. */
	queryDelayMs?: number;
}

export const FAKE_STACK: KnowledgeStack = { languages: ['python', 'typescript'], frameworks: [], domains: ['web'] };

export class FakeKnowledgeService implements KnowledgeService {
	readonly calls = { query: [] as KnowledgeQuery[], digest: 0, forFile: [] as string[], mustRulesFor: 0, detectStack: 0 };
	private readonly rules: FakeRule[];
	private readonly stackValue: KnowledgeStack;
	private readonly detectorItems: KnowledgeDetector[];
	private readonly gatePasses: boolean;
	private readonly delay: number;

	constructor(options: FakeServiceOptions) {
		this.rules = options.rules;
		this.stackValue = options.stack ?? FAKE_STACK;
		this.detectorItems = options.detectors ?? [];
		this.gatePasses = options.gatePasses ?? true;
		this.delay = options.queryDelayMs ?? 0;
	}

	status(): KnowledgeStatus {
		return { packHash: 'fake', packVersion: '0', packSource: 'bundled', activeRules: this.rules.length, layers: {}, backend: 'unavailable', problems: [] };
	}

	private line(rule: FakeRule): string {
		return `[${rule.id}] ${(rule.level ?? 'must').toUpperCase()} (${rule.severity ?? 'warn'}): ${rule.text}`;
	}

	private result(text: string, rules: FakeRule[], passed: boolean): KnowledgeResult {
		return {
			text,
			rules: rules.map(rule => ({ id: rule.id, level: rule.level ?? 'must', severity: rule.severity ?? 'warn', score: 1, lane: 'fake' })),
			classification: 'task',
			gate: { passed, reason: passed ? 'fake' : 'fake-gated' },
			origin: 'local',
			tookMs: 0,
			packHash: 'fake',
		};
	}

	async query(q: KnowledgeQuery): Promise<KnowledgeResult> {
		this.calls.query.push(q);
		if (this.delay > 0) {
			await new Promise(resolve => setTimeout(resolve, this.delay));
		}
		return this.queryLocal(q);
	}

	queryLocal(q: KnowledgeQuery): KnowledgeResult {
		const words = q.query.toLowerCase();
		const exclude = new Set(q.excludeIds ?? []);
		const hits = this.rules.filter(rule => !exclude.has(rule.id) && (rule.triggers ?? []).some(trigger => words.includes(trigger.toLowerCase())));
		if (!this.gatePasses || hits.length === 0) {
			return this.result('', [], false);
		}
		return this.result(hits.map(rule => this.line(rule)).join('\n'), hits, true);
	}

	digest(_stack: KnowledgeStack, budgetTokens: number): KnowledgeDigest {
		this.calls.digest++;
		const lines: string[] = [];
		const ids: string[] = [];
		let used = 0;
		for (const rule of this.rules.filter(candidate => candidate.digest)) {
			const line = this.line(rule);
			const cost = Math.ceil(line.length / 4) + 1;
			if (used + cost > budgetTokens) {
				break;
			}
			lines.push(line);
			ids.push(rule.id);
			used += cost;
		}
		return { text: lines.join('\n'), ruleIds: ids, tokens: used };
	}

	get(id: string): KnowledgeRule | undefined {
		const rule = this.rules.find(candidate => candidate.id === id);
		return rule ? this.toRule(rule) : undefined;
	}

	private toRule(rule: FakeRule): KnowledgeRule {
		return { id: rule.id, title: rule.title, level: rule.level ?? 'must', severity: rule.severity ?? 'warn', rule: rule.text, concern: 'fake', topics: [], applies: { globs: rule.globs } };
	}

	forFile(filePath: string, _stack: KnowledgeStack, opts: { exclude: ReadonlySet<string>; max: number; budgetTokens: number }): KnowledgeFileAttach {
		this.calls.forFile.push(filePath);
		const hits = this.rules.filter(rule => !opts.exclude.has(rule.id) && !rule.noAttach && (rule.globs ?? []).some(glob => globMatch(glob, filePath))).slice(0, opts.max);
		const lines: string[] = [];
		const ids: string[] = [];
		let used = 0;
		for (const rule of hits) {
			const line = this.line(rule);
			const cost = Math.ceil(line.length / 4) + 1;
			if (used + cost > opts.budgetTokens) {
				break;
			}
			lines.push(line);
			ids.push(rule.id);
			used += cost;
		}
		return { text: lines.join('\n'), ruleIds: ids };
	}

	mustRulesFor(changedFiles: readonly string[], _stack: KnowledgeStack): KnowledgeRule[] {
		this.calls.mustRulesFor++;
		const rank = { block: 0, warn: 1, hint: 2 } as const;
		return this.rules
			.filter(rule => (rule.level ?? 'must') === 'must' && (rule.globs ?? []).some(glob => changedFiles.some(file => globMatch(glob, file))))
			.sort((a, b) => rank[a.severity ?? 'warn'] - rank[b.severity ?? 'warn'])
			.map(rule => this.toRule(rule));
	}

	detectStack(): KnowledgeStack {
		this.calls.detectStack++;
		return this.stackValue;
	}

	feedback(): void {
		// Counters only; nothing to record.
	}

	detectors(): readonly KnowledgeDetector[] {
		return this.detectorItems;
	}
}

export const SQL_DETECTOR: KnowledgeDetector = {
	id: 'DET-SEC-SQL-FORMAT',
	rules: ['SEC-INJ-001'],
	languages: ['python'],
	globs: ['**/*.py'],
	scope: 'line',
	pattern: '\\bexecute\\(\\s*f["\']',
	message: 'SQL is built with an f-string; bind the values as parameters instead.',
	severity: 'block',
	level: 'must',
	fixtures: { pos: ['cur.execute(f"SELECT * FROM t WHERE id = {x}")', 'db.execute(f\'DELETE FROM t WHERE id = {x}\')'], neg: ['cur.execute("SELECT * FROM t WHERE id = ?", (x,))', 'print(f"hello {x}")'] },
};

export const DEFAULT_RULES: FakeRule[] = [
	{ id: 'SEC-INJ-001', title: 'Bind SQL values as parameters', text: 'Never build SQL from strings; bind values as parameters.', severity: 'block', globs: ['**/*.py'], triggers: ['sql', 'query from user input'], digest: true },
	{ id: 'CC-ERR-003', title: 'Do not swallow errors', text: 'Catch a specific error and handle or log it; never pass silently.', severity: 'warn', globs: ['**/*.py', '**/*.ts'], triggers: ['error handling'], digest: true },
	{ id: 'TST-FLK-002', title: 'No sleeps in tests', text: 'Wait on a condition, not on the clock.', severity: 'hint', level: 'should', globs: ['**/*.test.ts'], triggers: ['flaky'], digest: true },
	{ id: 'DS-TYPE-006', title: 'No exported any', text: 'Export precise types; never any.', severity: 'warn', globs: ['**/*.ts'], triggers: ['typescript types'], digest: false },
];
