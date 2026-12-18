/**
 * Public contract of the editor-side Teenva Knowledge service (K4).
 *
 * Two workstreams build against this file at the same time:
 *  - K4a implements it (pack loader, local engine, backend merge, sync): `service.ts` exports `getKnowledgeService()`.
 *  - K4b consumes it (prompt protocol block and digest, glob attach, per-turn injection, ledger, finish check,
 *    detectors, `best_practices`-adjacent prompts).
 * Change a type here only together with the other workstream; additions are fine, renames and removals are not.
 *
 * Semantics (Python reference: `teenvaai-ai-web/backend/tnv/utils/knowledge_engine.py`, pack format:
 * `teenvaai-ai-web/backend/knowledge/PACK-FORMAT.md`):
 *  - `pull` = the model or the user asked for rules: no confidence gate, top results.
 *  - `push` = automatic injection (per-turn, glob attach): confidence-gated; an empty result is a normal outcome and
 *    costs 0 tokens.
 *  - The backend is asked first when the user is signed in and the server advertises `knowledge`, within a time cap
 *    (400 ms push, 700 ms pull). Any failure is silent and the local engine answers. The local engine always works
 *    offline with no account.
 */

export type KnowledgePhase = 'plan' | 'implement' | 'review' | 'debug' | 'refactor';
export type KnowledgeLevel = 'must' | 'should' | 'may';
export type KnowledgeSeverity = 'block' | 'warn' | 'hint';
export type KnowledgeMode = 'push' | 'pull';
export type KnowledgeOrigin = 'backend' | 'local' | 'merged';

/** Tokens use the shared vocabulary (`backend/knowledge/tools/vocab.yaml`), for example `python`, `fastapi`, `postgres`, `web`. */
export interface KnowledgeStack {
	languages: string[];
	frameworks: string[];
	/** For example `web`, `saas`, `fintech`, `eu-gdpr`. `web` is implied for any project with a UI surface. */
	domains: string[];
}

export interface KnowledgeQuery {
	query: string;
	stack?: KnowledgeStack;
	/** Paths the user is working on (workspace-relative); used for glob scoping. */
	activePaths?: string[];
	phase?: KnowledgePhase;
	/** Rule ids already shown this session; never returned again. */
	excludeIds?: readonly string[];
	/** Upper bound for the rendered text. Push default 400, pull default 450 (about 1,800 characters). */
	tokenBudget?: number;
	/** Default `pull`. */
	mode?: KnowledgeMode;
	/** Pull only: include `why` and the good/bad example of the top rule. */
	detail?: boolean;
	/** K4a addition: restrict to rules of these topics (pack topics, for example `security`, `testing`). */
	topics?: readonly string[];
	/** K4a addition: at most this many rules (1 to 8 in the `best_practices` tool). */
	limit?: number;
}

export interface KnowledgeHit {
	id: string;
	level: KnowledgeLevel;
	severity: KnowledgeSeverity;
	score: number;
	lane: string;
}

export interface KnowledgeResult {
	/** Ready to inject, compact lines like `[SEC-INJ-001] MUST (block): <rule>`. Empty string when nothing passed. */
	text: string;
	rules: KnowledgeHit[];
	classification: 'id' | 'error' | 'smell' | 'task' | 'concept' | string;
	gate: { passed: boolean; reason: string };
	origin: KnowledgeOrigin;
	tookMs: number;
	packHash: string;
}

export interface KnowledgeRule {
	id: string;
	title: string;
	level: KnowledgeLevel;
	severity: KnowledgeSeverity;
	/** The rule statement (40 to 500 characters). */
	rule: string;
	why?: string;
	good?: string;
	bad?: string;
	concern: string;
	topics: string[];
	applies: { languages?: string[]; frameworks?: string[]; domains?: string[]; phases?: KnowledgePhase[]; globs?: string[] };
	related?: string[];
	refs?: { kind: string; id: string; url?: string }[];
	deferToProject?: boolean;
	/** Set when the requested id was superseded; `id` is then the active successor. */
	redirectedFrom?: string;
}

export interface KnowledgeDigest {
	/** Compact lines, highest severity first, for the system prompt. */
	text: string;
	ruleIds: string[];
	tokens: number;
}

export interface KnowledgeFileAttach {
	/** Appended to a tool result; empty when no new rule applies. */
	text: string;
	ruleIds: string[];
}

/** Where a rule came from; user and project layers override or disable built-in rules. */
export type KnowledgeLayer = 'builtin' | 'server' | 'user' | 'project';

export interface KnowledgeStatus {
	packHash: string;
	packVersion: string;
	/** `bundled` until a newer pack is downloaded and validated, then `server`. */
	packSource: 'bundled' | 'server';
	activeRules: number;
	layers: Partial<Record<KnowledgeLayer, number>>;
	backend: 'unavailable' | 'ok' | 'circuit-open';
	/** Problems found while loading layers; never thrown. */
	problems: string[];
}

export interface KnowledgeService {
	status(): KnowledgeStatus;

	/** Backend first (if enabled and healthy) within the time cap, local fallback, local-only layers merged in. Never throws. */
	query(q: KnowledgeQuery, signal?: AbortSignal): Promise<KnowledgeResult>;
	/** Local engine only (synchronous, under 2 ms). */
	queryLocal(q: KnowledgeQuery): KnowledgeResult;

	/** The stack digest for the system prompt (precomputed per stack, under 1 ms). 250 tokens for small windows, up to 700. */
	digest(stack: KnowledgeStack, budgetTokens: number): KnowledgeDigest;

	/** One rule by id, following redirects. */
	get(id: string): KnowledgeRule | undefined;

	/**
	 * Rules that apply to a file being read or edited (glob and language scoped), at most `max`, never ids in `exclude`,
	 * within `budgetTokens`. Used to append guidance to a tool result.
	 */
	forFile(filePath: string, stack: KnowledgeStack, opts: { exclude: ReadonlySet<string>; max: number; budgetTokens: number }): KnowledgeFileAttach;

	/**
	 * `must` rules that apply to the changed files, for the finish checklist (block severity first).
	 * `shownIds` are rules the model already saw this session (they are reported as `shown` so the checklist can say so).
	 */
	mustRulesFor(changedFiles: readonly string[], stack: KnowledgeStack): KnowledgeRule[];

	/** Cheap, cached stack detection from manifests and file extensions of the workspace. */
	detectStack(input: { files: readonly string[]; manifests?: Readonly<Record<string, string>>; explicit?: Partial<KnowledgeStack> }): KnowledgeStack;

	/** Fire and forget: tell the server a rule was applied, ignored or wrong. Counters only. */
	feedback(ruleId: string, outcome: 'applied' | 'ignored' | 'wrong'): void;

	/**
	 * K4b addition (optional so K4a can add it when the pack loader is done): the compiled detectors of the active pack,
	 * `pack.detectors.items`, as is. Absent or empty means no detector runs.
	 */
	detectors?(): readonly KnowledgeDetector[];
}

/**
 * One compiled detector of the pack's `detectors.items` (K4b addition; format in `PACK-FORMAT.md` section 12 and
 * `backend/knowledge/tools/detectors.py`). The service only hands the list through; the runner is
 * `knowledge/detectors/run.ts`.
 */
export interface KnowledgeDetector {
	/** `DET-SEC-SQL-FORMAT` */
	id: string;
	/** Rule ids it supports; the first one gave `severity` and `level`. */
	rules: string[];
	languages: string[];
	/** Same glob syntax as rule globs (`*`, `**`, `**\/`, `?`). A file is scanned when a glob matches and no `exclude` glob does. */
	globs: string[];
	exclude?: string[];
	/** `line` (default): one match attempt per line. `file`: the whole text. */
	scope?: 'line' | 'file';
	/** Letters from `i` and `m`. */
	flags?: string;
	/** Portable regex (intersection of JavaScript and Python). */
	pattern: string;
	message: string;
	severity: KnowledgeSeverity;
	level: KnowledgeLevel;
	/** Test snippets: every positive must match, every negative must not. */
	fixtures?: { pos: string[]; neg: string[] };
}

/** Narrow shape of the backend client the service needs; implemented on top of `BackendBoost`. */
export interface KnowledgeBackendClient {
	available(): boolean;
	context(q: KnowledgeQuery, signal?: AbortSignal): Promise<KnowledgeResult | undefined>;
	manifest(): Promise<{ packVersion: string; packHash: string } | undefined>;
	pack(ifNoneMatch?: string): Promise<{ etag: string; body: string } | 'not-modified' | undefined>;
	feedback(ruleId: string, outcome: string): Promise<void>;
	/**
	 * K4a additions. `context` resolves undefined when the backend declined (off, or a 4xx for this request) and REJECTS on
	 * a transport or server failure; only rejections and timeouts count against the circuit breaker.
	 * `refresh` learns whether the server advertises `knowledge` (cached; the service races it against the time cap).
	 * `rule` fetches one rule with detail when the local detail file is missing.
	 */
	refresh?(): Promise<void>;
	rule?(id: string, signal?: AbortSignal): Promise<KnowledgeRule | undefined>;
}
