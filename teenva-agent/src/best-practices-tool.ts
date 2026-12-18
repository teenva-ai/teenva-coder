/**
 * Standalone `best_practices` tool: pull via KnowledgeService.query (same shape as the extension knowledgeTool).
 * Pack-only: if the knowledge pack is missing, returns a clear error (v1 cards retired).
 */
import type { KnowledgePhase, KnowledgeRule, KnowledgeService } from './knowledge/api.ts';
import { LEVEL_WORD } from './knowledge/pack.ts';
import { currentKnowledgeService } from './knowledge/provider.ts';
import { fsStackInputs } from './knowledge/session.ts';
import { ALL_TOPICS } from './knowledge/topics.ts';
import type { TeenvaHost, ToolOutcome } from './types.ts';

export const KNOWLEDGE_TOOL_FOOTER = 'Project conventions override rules marked defer-to-project; cite the rule id when you rely on it.';
export const KNOWLEDGE_TOOL_CHAR_CAP = 1800;
export const PACK_REQUIRED = 'best_practices is unavailable: knowledge pack is required and could not be loaded. Continue from your own knowledge.';
const NOTHING_FOUND = 'No matching rule in the knowledge base. Continue from your own knowledge.';
const PHASES: readonly string[] = ['plan', 'implement', 'review', 'debug', 'refactor'];

/** Keep whole lines while body and footer fit in the cap; the first line is cut rather than dropped. */
export function capKnowledgeText(body: string, footer = KNOWLEDGE_TOOL_FOOTER, cap = KNOWLEDGE_TOOL_CHAR_CAP): string {
	const room = cap - footer.length - 1;
	const lines = body.split('\n');
	const kept: string[] = [];
	let used = 0;
	for (const line of lines) {
		const cost = line.length + (kept.length ? 1 : 0);
		if (used + cost > room) {
			if (!kept.length) {
				kept.push(`${line.slice(0, Math.max(0, room - 1))}…`);
			}
			break;
		}
		kept.push(line);
		used += cost;
	}
	return `${kept.join('\n')}\n${footer}`;
}

export function formatKnowledgeRule(rule: KnowledgeRule): string {
	const lines: string[] = [];
	if (rule.redirectedFrom) {
		lines.push(`(${rule.redirectedFrom} was superseded by ${rule.id})`);
	}
	lines.push(`[${rule.id}] ${LEVEL_WORD[rule.level]} (${rule.severity}): ${rule.rule}`);
	if (rule.why) {
		lines.push(`  why: ${rule.why}`);
	}
	if (rule.good) {
		lines.push(`  good: ${rule.good}`);
	}
	if (rule.bad) {
		lines.push(`  bad: ${rule.bad}`);
	}
	if (rule.related?.length) {
		lines.push(`  related: ${rule.related.slice(0, 5).join(', ')}`);
	}
	if (rule.deferToProject) {
		lines.push('  defer-to-project: yes');
	}
	return lines.join('\n');
}

function topicsOf(input: Record<string, unknown>): string[] | undefined {
	const raw = [
		...(Array.isArray(input.topics) ? input.topics : typeof input.topics === 'string' ? String(input.topics).split(/[,\s]+/) : []),
		...(typeof input.topic === 'string' ? [input.topic] : []),
	].map(t => String(t).trim().toLowerCase()).filter(t => t && (ALL_TOPICS as readonly string[]).includes(t));
	return raw.length ? [...new Set(raw)] : undefined;
}

function limitOf(value: unknown): number | undefined {
	const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
	return Number.isFinite(n) ? Math.max(1, Math.min(8, Math.floor(n))) : undefined;
}

type ServiceWithPack = KnowledgeService & {
	hasPack?(): boolean;
	getDetailed?(id: string, signal?: AbortSignal): Promise<KnowledgeRule | undefined>;
};

async function stackFor(host: TeenvaHost, service: KnowledgeService) {
	try {
		const inputs = await fsStackInputs(host.workspaceRoot);
		return service.detectStack({ files: inputs.files, manifests: inputs.manifests });
	} catch {
		return undefined;
	}
}

/** Pull engineering rules for the standalone runtime. Never throws. */
export async function bestPracticesTool(input: Record<string, unknown>, host: TeenvaHost): Promise<ToolOutcome> {
	const query = String(input.query ?? '').trim();
	const id = String(input.id ?? '').trim();
	try {
		const service = currentKnowledgeService() as ServiceWithPack | undefined;
		if (!service) {
			return { success: true, output: 'best_practices is unavailable: no knowledge service. Continue from your own knowledge.' };
		}
		if (typeof service.hasPack === 'function' && !service.hasPack()) {
			return { success: true, output: PACK_REQUIRED };
		}
		if (id) {
			const rule = typeof service.getDetailed === 'function'
				? await service.getDetailed(id)
				: service.get(id);
			return {
				success: true,
				output: rule
					? capKnowledgeText(formatKnowledgeRule(rule))
					: capKnowledgeText(`No rule with the id ${id.slice(0, 40)}. Search by describing the concern in "query" instead.`),
			};
		}
		if (!query) {
			return { success: true, output: 'best_practices needs a query (the concern you are about to work on) or a rule id.' };
		}
		const phase = PHASES.includes(String(input.phase)) ? input.phase as KnowledgePhase : undefined;
		const result = await service.query({
			query,
			stack: await stackFor(host, service),
			phase,
			mode: 'pull',
			topics: topicsOf(input),
			limit: limitOf(input.limit) ?? 4,
			detail: input.detail === true,
			tokenBudget: 450,
		});
		return { success: true, output: result.text.trim() ? capKnowledgeText(result.text) : NOTHING_FOUND };
	} catch (error) {
		return {
			success: true,
			output: `best_practices is unavailable: ${error instanceof Error ? error.message : String(error)}. Continue from your own knowledge.`,
		};
	}
}
