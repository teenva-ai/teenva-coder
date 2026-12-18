/**
 * Short imperative checklists for review passes. They work with any model:
 * the text is small, every item has a stable id, and a finding must cite file:line.
 * Used by the review and security subagent profiles, the finish-gate nudge, and
 * the solid-review and security-review skills (a sync script + test keep the skills in sync).
 *
 * Source data is thin: stable `id`, pack `rules[]`, and for security `owasp` + `cwe`.
 * The Teenva knowledge pack is the source of normative wording; the one-line `check` is
 * derived at load from the first rule's title (clipped). `checklistFromService` drops
 * rule ids a live service no longer has.
 */

import { loadBundledPack } from './knowledge/bundled.ts';

export interface ChecklistItem {
	/** Stable id. A finding cites it. */
	id: string;
	/** One imperative check, under about 120 characters (from the pack title). */
	check: string;
	/** Ids of the knowledge-pack rules behind this check. A finding cites one of them. */
	rules?: readonly string[];
}

export interface SecurityChecklistItem extends ChecklistItem {
	/** OWASP Top 10:2025 category, for example `A05 Injection`. */
	owasp: string;
	/** Most specific CWE for the weakness. */
	cwe: string;
}

/** Thin source row: no duplicated rule wording. */
export interface ChecklistDef {
	id: string;
	rules: readonly string[];
}

export interface SecurityChecklistDef extends ChecklistDef {
	owasp: string;
	cwe: string;
}

const CHECK_TITLE_MAX = 110;

export const SOLID_DEFS: readonly ChecklistDef[] = [
	{ id: 'SRP', rules: ['DS-SOLID-001', 'CC-FUNC-001'] },
	{ id: 'OCP', rules: ['DS-SOLID-003'] },
	{ id: 'LSP', rules: ['DS-SOLID-004', 'DS-INH-001'] },
	{ id: 'ISP', rules: ['DS-SOLID-005'] },
	{ id: 'DIP', rules: ['DS-SOLID-006', 'DS-PAT-015'] },
	{ id: 'COH', rules: ['CC-FUNC-002', 'DS-REUSE-006'] },
	{ id: 'CPL', rules: ['DS-MOD-001', 'ARC-MONO-002'] },
	{ id: 'SIZ', rules: ['CC-FUNC-003', 'CC-FLOW-002', 'CC-FUNC-004'] },
	{ id: 'DUP', rules: ['DS-REUSE-002'] },
	{ id: 'CNV', rules: ['CC-NAME-011', 'CC-ERR-004'] },
];

export const REVIEW_DEFS: readonly ChecklistDef[] = [
	{ id: 'COR', rules: ['CC-FUNC-008'] },
	{ id: 'ERR', rules: ['CC-ERR-003', 'CC-ERR-005'] },
	{ id: 'TST', rules: ['TST-ASSERT-001', 'TST-FAIL-001'] },
	{ id: 'API', rules: ['DS-MOD-002', 'API-VER-002'] },
	{ id: 'SAF', rules: ['SEC-INJ-001', 'SEC-INJ-004', 'SEC-XSS-001', 'SEC-SECR-001'] },
	{ id: 'PRF', rules: ['PRF-N1-001', 'PRF-MEM-001'] },
	{ id: 'SCP', rules: ['CC-REF-002', 'CC-DEAD-002'] },
	{ id: 'STY', rules: ['CC-NAME-011', 'CC-FMT-001'] },
];

/** UI consistency review: spacing, colors and class patterns vs sibling components (5.10.F1). */
export const UI_CONSISTENCY_DEFS: readonly ChecklistDef[] = [
	{ id: 'SPC', rules: ['UI-LAYOUT-001', 'UI-TOK-001'] },
	{ id: 'CLR', rules: ['UI-TOK-002', 'UI-TOK-003'] },
	{ id: 'CLS', rules: ['UI-COMP-001', 'CC-FMT-001'] },
	{ id: 'GAP', rules: ['UI-LAYOUT-002', 'UI-SYS-001'] },
	{ id: 'PAT', rules: ['UI-COMP-002', 'UI-SYS-002'] },
];

/** OWASP labels are Top 10:2025 (see backend knowledge/curation/owasp-2025-migration.md). */
export const SECURITY_DEFS: readonly SecurityChecklistDef[] = [
	{ id: 'SEC01', owasp: 'A01 Broken Access Control', cwe: 'CWE-862', rules: ['SEC-AZ-001', 'SEC-AZ-002', 'SEC-AZ-003'] },
	{ id: 'SEC02', owasp: 'A01 Broken Access Control', cwe: 'CWE-22', rules: ['SEC-PATH-001'] },
	{ id: 'SEC03', owasp: 'A04 Cryptographic Failures', cwe: 'CWE-327', rules: ['SEC-CRY-001', 'SEC-AUTH-001'] },
	{ id: 'SEC04', owasp: 'A04 Cryptographic Failures', cwe: 'CWE-319', rules: ['SEC-TLS-001', 'SEC-TLS-002'] },
	{ id: 'SEC05', owasp: 'A05 Injection', cwe: 'CWE-89', rules: ['SEC-INJ-001', 'SEC-INJ-002'] },
	{ id: 'SEC06', owasp: 'A05 Injection', cwe: 'CWE-78', rules: ['SEC-INJ-004'] },
	{ id: 'SEC07', owasp: 'A05 Injection', cwe: 'CWE-79', rules: ['SEC-XSS-001', 'SEC-XSS-002'] },
	{ id: 'SEC08', owasp: 'A06 Insecure Design', cwe: 'CWE-770', rules: ['SEC-RATE-001', 'SEC-RATE-002'] },
	{ id: 'SEC09', owasp: 'A02 Security Misconfiguration', cwe: 'CWE-942', rules: ['SEC-CORS-001', 'SEC-CORS-002', 'SEC-CFG-001'] },
	{ id: 'SEC10', owasp: 'A03 Software Supply Chain Failures', cwe: 'CWE-1104', rules: ['SEC-SUP-001', 'SEC-SUP-002'] },
	{ id: 'SEC11', owasp: 'A07 Authentication Failures', cwe: 'CWE-798', rules: ['SEC-SECR-001', 'SEC-SECR-002'] },
	{ id: 'SEC12', owasp: 'A07 Authentication Failures', cwe: 'CWE-613', rules: ['SEC-SESS-002', 'SEC-SESS-003', 'SEC-SESS-004'] },
	{ id: 'SEC13', owasp: 'A08 Software or Data Integrity Failures', cwe: 'CWE-502', rules: ['SEC-DESER-001', 'SEC-INJ-005'] },
	{ id: 'SEC14', owasp: 'A09 Security Logging and Alerting Failures', cwe: 'CWE-532', rules: ['SEC-LOG-001', 'SEC-LOG-002'] },
	{ id: 'SEC15', owasp: 'A01 Broken Access Control', cwe: 'CWE-918', rules: ['SEC-SSRF-001'] },
];

let titleIndex: ReadonlyMap<string, string> | undefined;

/** First-rule titles from the bundled pack (sync). */
export function packTitleById(id: string): string | undefined {
	if (!titleIndex) {
		const map = new Map<string, string>();
		try {
			const pack = loadBundledPack().pack;
			if (pack) {
				for (const [ruleId, index] of pack.byId) {
					const title = pack.titles[index];
					if (typeof title === 'string' && title.length > 0) {
						map.set(ruleId, title);
					}
				}
			}
		} catch {
			// offline / missing pack: hydrate falls back below
		}
		titleIndex = map;
	}
	return titleIndex.get(id);
}

/** Visible for tests that stub titles. */
export function resetPackTitleCache(): void {
	titleIndex = undefined;
}

function clipCheck(text: string): string {
	if (text.length <= CHECK_TITLE_MAX) {
		return text;
	}
	return `${text.slice(0, CHECK_TITLE_MAX - 1).trimEnd()}…`;
}

function checkFromRules(rules: readonly string[], fallbackId: string): string {
	const first = rules[0];
	const title = first ? packTitleById(first) : undefined;
	if (title) {
		return clipCheck(title);
	}
	return clipCheck(first ? `Apply ${first}` : `Apply ${fallbackId}`);
}

export function hydrateChecklistItem(def: ChecklistDef): ChecklistItem {
	return { id: def.id, rules: def.rules, check: checkFromRules(def.rules, def.id) };
}

export function hydrateSecurityChecklistItem(def: SecurityChecklistDef): SecurityChecklistItem {
	return {
		id: def.id,
		owasp: def.owasp,
		cwe: def.cwe,
		rules: def.rules,
		check: checkFromRules(def.rules, def.id),
	};
}

export const SOLID_CHECKLIST: readonly ChecklistItem[] = SOLID_DEFS.map(hydrateChecklistItem);
export const REVIEW_CHECKLIST: readonly ChecklistItem[] = REVIEW_DEFS.map(hydrateChecklistItem);
export const UI_CONSISTENCY_CHECKLIST: readonly ChecklistItem[] = UI_CONSISTENCY_DEFS.map(hydrateChecklistItem);
export const SECURITY_CHECKLIST: readonly SecurityChecklistItem[] = SECURITY_DEFS.map(hydrateSecurityChecklistItem);

/** Upper bound for a rendered block. A test keeps every list under it. */
export const CHECKLIST_RENDER_CAP = 3000;

/**
 * Compact text block: a title line, then one `- ID: check` line per item.
 * Security items add `[OWASP, CWE]`. The result never exceeds `maxChars`;
 * whole items are dropped from the end rather than cut mid-line.
 */
export function renderChecklist(
	items: readonly (ChecklistItem | SecurityChecklistItem)[],
	options?: { title?: string; maxChars?: number },
): string {
	const cap = options?.maxChars ?? CHECKLIST_RENDER_CAP;
	const lines: string[] = [];
	let length = 0;
	if (options?.title) {
		lines.push(options.title);
		length = options.title.length;
	}
	for (const item of items) {
		const ids = item.rules && item.rules.length > 0 ? ` (rules: ${item.rules.join(', ')})` : '';
		const line = `- ${item.id}${isSecurity(item) ? ` [${item.owasp}, ${item.cwe}]` : ''}: ${item.check}${ids}`;
		if (length + line.length + 1 > cap) {
			break;
		}
		lines.push(line);
		length += line.length + 1;
	}
	return lines.join('\n');
}

export function renderReviewChecklist(): string {
	return renderChecklist(REVIEW_CHECKLIST, { title: 'Review checks:' });
}

export function renderSolidChecklist(): string {
	return renderChecklist(SOLID_CHECKLIST, { title: 'SOLID and structure checks:' });
}

export function renderSecurityChecklist(): string {
	return renderChecklist(SECURITY_CHECKLIST, { title: 'Security checks (OWASP Top 10:2025):' });
}

export function renderUiConsistencyChecklist(): string {
	return renderChecklist(UI_CONSISTENCY_CHECKLIST, { title: 'UI consistency checks:' });
}

function isSecurity(item: ChecklistItem | SecurityChecklistItem): item is SecurityChecklistItem {
	return 'owasp' in item && 'cwe' in item;
}

/** Markdown list for the solid-review skill Checks section (no OWASP/CWE). */
export function formatSolidSkillChecks(): string {
	const lines = ['## Checks (id: what to flag)'];
	for (const item of SOLID_CHECKLIST) {
		lines.push(`- ${item.id}: ${item.check}`);
	}
	return lines.join('\n');
}

/** Markdown list for the security-review skill Checks section. */
export function formatSecuritySkillChecks(): string {
	const lines = ['## Checks (id: category, CWE. Rules: ids in the Teenva knowledge base)'];
	for (const item of SECURITY_CHECKLIST) {
		const rules = (item.rules ?? []).join(', ');
		lines.push(`- ${item.id}: ${item.owasp}, ${item.cwe}. ${item.check}. Rules: ${rules}.`);
	}
	return lines.join('\n');
}

/** What `checklistFromService` needs from the knowledge service. Structural, so this file imports nothing from the service. */
export interface ChecklistRuleSource {
	get(id: string): { id: string; title: string; severity: string; level: string } | undefined;
}

/**
 * The same list, checked against a live service: rule ids the service (pack, user or project layers) no longer has are
 * dropped from each item, so a review never cites a retired id. An item whose rules are all gone keeps its one-line
 * check, so the list never shrinks. Without a service the list is returned as it is.
 */
export function checklistFromService<T extends ChecklistItem>(items: readonly T[], source: ChecklistRuleSource | undefined): T[] {
	if (!source) {
		return [...items];
	}
	return items.map(item => {
		const rules = (item.rules ?? []).filter(id => {
			try {
				return source.get(id) !== undefined;
			} catch {
				return true;
			}
		});
		return { ...item, rules };
	});
}
