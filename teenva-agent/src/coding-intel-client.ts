/**
 * Typed calls to the Teenva backend's coding-intelligence endpoints (the "boost" tier).
 *
 * Every function returns `undefined` when the user has no Teenva account, the server does not offer the feature, a
 * user setting forces the local path, or the call fails. The caller then uses its local implementation. Nothing here
 * throws. The shapes below are the wire contract with `teenvaai-ai-web/backend/tnv/routers/coding_*.py`; see
 * `.tmp/section4-plan.md` for the full description.
 */

import type { BackendBoost } from './backend-boost.ts';

export type KnowledgeTopic =
	| 'architecture' | 'design-patterns' | 'solid' | 'performance' | 'docs' | 'security'
	| 'testing' | 'debugging' | 'refactoring' | 'api' | 'database';

export interface KnowledgeCard {
	id: string;
	topic: KnowledgeTopic | string;
	title: string;
	/** Plain text, at most 1,200 characters. */
	text: string;
	/** Path of the source note inside best-practices-knowledge. */
	source: string;
	score?: number;
}

export interface RequirementsAnalysis {
	goal: string;
	acceptance_criteria: string[];
	open_questions: string[];
	risks?: string[];
}

export type Severity = 'high' | 'medium' | 'low';

export interface ReviewFinding {
	severity: Severity;
	file: string;
	line: number;
	category: string;
	finding: string;
	suggestion?: string;
}

export interface SecurityFinding {
	severity: Severity;
	cwe: string;
	owasp: string;
	file: string;
	line: number;
	rule: string;
	finding: string;
	fix?: string;
}

export interface PlanStep {
	id: string;
	text: string;
	status: 'pending' | 'in_progress' | 'done' | 'skipped' | 'leftover';
	files?: string[];
	verify?: string;
}

export interface StoredPlan {
	plan_id: string;
	revision: number;
	title: string;
	steps: PlanStep[];
	updated_at: number;
}

export interface ProjectOverview {
	exists: boolean;
	modules: Array<{ name: string; file_count: number; languages: Record<string, number> }>;
	entrypoints: string[];
	hubs: Array<{ path: string; importers: number }>;
	layers?: string[];
	cycles?: string[][];
	stack?: string[];
	summary: string | null;
	summary_status: string;
	updated_at: number | null;
}

export interface RefactorSignals {
	exists: boolean;
	duplicates: Array<{ content_hash: string; paths: string[] }>;
	high_fan_in: Array<{ path: string; importers: number }>;
	high_fan_out: Array<{ path: string; imports: number }>;
	dead_exports: Array<{ path: string; symbol: string }>;
	large_files: Array<{ path: string; size: number }>;
}

export interface ErrorSignatureMatch {
	signature: string;
	title: string;
	cause: string;
	fix: string;
	source: string;
	score: number;
}

const BASE = '/agent-tools';

export function searchKnowledge(boost: BackendBoost, query: string, topics?: string[], limit = 4): Promise<{ cards: KnowledgeCard[] } | undefined> {
	return boost.post('knowledge', `${BASE}/knowledge/search`, { query, topics, limit }, 8_000);
}

export function analyzeRequirements(boost: BackendBoost, task: string, repoSummary?: string): Promise<RequirementsAnalysis | undefined> {
	return boost.post('requirements', `${BASE}/requirements`, { task, repo_summary: repoSummary }, 15_000);
}

export function reviewDiff(boost: BackendBoost, diff: string, options: { intent?: string; files?: string[]; focus?: string[] } = {}): Promise<{ findings: ReviewFinding[]; summary: string; rubric_version: string } | undefined> {
	return boost.post('review', `${BASE}/review`, { diff, ...options }, 60_000);
}

export function scanSecurity(boost: BackendBoost, diff: string, options: { files?: string[]; confirm_with_model?: boolean } = {}): Promise<{ findings: SecurityFinding[]; scanned_lines: number; rules_version: string } | undefined> {
	return boost.post('security_scan', `${BASE}/security-scan`, { diff, ...options }, 30_000);
}

export function savePlan(boost: BackendBoost, repoId: string, plan: { plan_id?: string; title: string; steps: PlanStep[] }): Promise<{ plan_id: string; revision: number } | undefined> {
	return boost.post('plans', `${BASE}/plans/save`, { repo_id: repoId, ...plan }, 8_000);
}

export function getPlan(boost: BackendBoost, repoId: string, planId?: string): Promise<{ plan: StoredPlan | null } | undefined> {
	return boost.post('plans', `${BASE}/plans/get`, { repo_id: repoId, plan_id: planId }, 8_000);
}

export function projectOverview(boost: BackendBoost, repoId: string, refresh = false): Promise<ProjectOverview | undefined> {
	return boost.post('project_overview', `${BASE}/project-overview`, { repo_id: repoId, refresh }, 60_000);
}

export function refactorSignals(boost: BackendBoost, repoId: string, limit = 20): Promise<RefactorSignals | undefined> {
	return boost.post('refactor_signals', `${BASE}/refactor-signals`, { repo_id: repoId, limit }, 15_000);
}

export function lookupErrorSignature(boost: BackendBoost, error: string, context: { language?: string; tool?: string } = {}): Promise<{ matches: ErrorSignatureMatch[] } | undefined> {
	return boost.post('error_signatures', `${BASE}/error-signatures/lookup`, { error, ...context }, 6_000);
}

export function reportErrorFix(boost: BackendBoost, error: string, fixSummary: string, verified: boolean): Promise<{ stored: boolean } | undefined> {
	return boost.post('error_signatures', `${BASE}/error-signatures/report`, { error, fix_summary: fixSummary, verified }, 6_000);
}

// ----------------------------------------------------------------------------------------------------------------
// Teenva Knowledge base (K3 endpoints). Wire shapes of `teenvaai-ai-web/backend/tnv/routers/coding_knowledge.py`.
// Unlike the calls above these do not use `boost.post`: the knowledge service owns its own failure policy (time caps,
// circuit breaker), a 304 is a normal answer, and the pack is a GET with an ETag.
// ----------------------------------------------------------------------------------------------------------------

export interface KnowledgeStackWire {
	languages?: string[];
	frameworks?: string[];
	domains?: string[];
}

export interface KnowledgeContextRequest {
	query: string;
	stack?: KnowledgeStackWire;
	active_paths?: string[];
	phase?: string;
	exclude_ids?: string[];
	token_budget?: number;
	mode?: 'push' | 'pull';
	detail?: boolean;
}

/** `POST /knowledge/search`: the pull path with a topic filter and a limit. */
export interface KnowledgeSearchRequest extends Omit<KnowledgeContextRequest, 'token_budget' | 'detail'> {
	topics?: string[];
	limit?: number;
	levels?: string[];
}

export interface KnowledgeRuleRow {
	id: string;
	level: string;
	severity: string;
	score: number;
	lane: string;
}

export interface KnowledgeContextResponse {
	text: string;
	rules: KnowledgeRuleRow[];
	classification: string;
	lanes_used?: string[];
	gate: { passed: boolean; reason: string };
	took_ms?: number;
	pack_hash?: string | null;
	mode?: string;
	tokens?: number;
}

export interface KnowledgeManifestResponse {
	pack_version: string;
	pack_hash: string;
	rules?: number;
	active_rules?: number;
	redirects?: number;
	vectors?: boolean;
	updated_at?: string | number | null;
}

export type KnowledgeCallOptions = { signal?: AbortSignal; timeoutMs?: number };

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

/** Outcome of a knowledge call; `error` marks the answers that should count against the backend (5xx, 429, timeout, network). */
export interface KnowledgeCallResult<T> {
	value?: T;
	/** True for transport failures and server errors; false for a clean answer or a request the server refused as invalid (4xx). */
	failed: boolean;
	status?: number;
}

function classify<T>(status: number | undefined, value: T | undefined): KnowledgeCallResult<T> {
	if (status === undefined) {
		return { failed: true };
	}
	if (status >= 200 && status < 300 && value !== undefined) {
		return { value, failed: false, status };
	}
	const refused = status >= 400 && status < 500 && status !== 408 && status !== 429;
	return { failed: !refused, status };
}

export async function knowledgeContext(boost: BackendBoost, body: KnowledgeContextRequest, options: KnowledgeCallOptions = {}): Promise<KnowledgeCallResult<KnowledgeContextResponse>> {
	const response = await boost.request('knowledge', 'POST', `${BASE}/knowledge/context`, { body, timeoutMs: options.timeoutMs ?? 700, signal: options.signal });
	return classify(response?.status, response && response.status < 300 ? parseJson(response.text) as KnowledgeContextResponse | undefined : undefined);
}

export async function knowledgeSearch(boost: BackendBoost, body: KnowledgeSearchRequest, options: KnowledgeCallOptions = {}): Promise<KnowledgeCallResult<KnowledgeContextResponse>> {
	const response = await boost.request('knowledge', 'POST', `${BASE}/knowledge/search`, { body, timeoutMs: options.timeoutMs ?? 700, signal: options.signal });
	return classify(response?.status, response && response.status < 300 ? parseJson(response.text) as KnowledgeContextResponse | undefined : undefined);
}

export async function knowledgeManifest(boost: BackendBoost, options: KnowledgeCallOptions = {}): Promise<KnowledgeManifestResponse | undefined> {
	const response = await boost.request('knowledge', 'GET', `${BASE}/knowledge/manifest`, { timeoutMs: options.timeoutMs ?? 8_000, signal: options.signal });
	if (!response || response.status < 200 || response.status >= 300) {
		return undefined;
	}
	const parsed = parseJson(response.text) as Partial<KnowledgeManifestResponse> | undefined;
	return parsed && typeof parsed.pack_hash === 'string' && typeof parsed.pack_version === 'string' ? parsed as KnowledgeManifestResponse : undefined;
}

/**
 * The compiled pack as text (the caller validates it). `If-None-Match` carries the ETag of the pack the editor holds,
 * so an unchanged pack costs one 304.
 */
export async function knowledgePack(boost: BackendBoost, ifNoneMatch?: string, options: KnowledgeCallOptions = {}): Promise<{ etag: string; body: string } | 'not-modified' | undefined> {
	const etag = ifNoneMatch ? (ifNoneMatch.startsWith('"') || ifNoneMatch.startsWith('W/') ? ifNoneMatch : `"${ifNoneMatch}"`) : undefined;
	const response = await boost.request('knowledge', 'GET', `${BASE}/knowledge/pack`, {
		headers: { Accept: 'application/json', ...(etag ? { 'If-None-Match': etag } : {}) },
		timeoutMs: options.timeoutMs ?? 30_000,
		signal: options.signal,
	});
	if (!response) {
		return undefined;
	}
	if (response.status === 304) {
		return 'not-modified';
	}
	if (response.status < 200 || response.status >= 300 || !response.text) {
		return undefined;
	}
	return { etag: (response.headers?.etag ?? '').replace(/^W\//, '').replace(/^"|"$/g, ''), body: response.text };
}

/** One rule with `why`, `good`, `bad` and `refs`. Undefined when unknown (404) or on any failure. */
export async function knowledgeRule(boost: BackendBoost, id: string, options: KnowledgeCallOptions = {}): Promise<Record<string, unknown> | undefined> {
	const response = await boost.request('knowledge', 'GET', `${BASE}/knowledge/rules/${encodeURIComponent(id.slice(0, 40))}`, { timeoutMs: options.timeoutMs ?? 700, signal: options.signal });
	if (!response || response.status < 200 || response.status >= 300) {
		return undefined;
	}
	const parsed = parseJson(response.text);
	return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : undefined;
}

/** Counters only; failures are swallowed. */
export async function knowledgeFeedback(boost: BackendBoost, ruleId: string, outcome: 'applied' | 'ignored' | 'wrong'): Promise<void> {
	await boost.request('knowledge', 'POST', `${BASE}/knowledge/feedback`, { body: { rule_id: ruleId.slice(0, 40), outcome }, timeoutMs: 3_000 });
}
