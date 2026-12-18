/**
 * best_practices: short, relevant engineering rules for any model, from the Teenva Knowledge base. Read-only, so it
 * stays available in ask and plan mode. The local engine over the bundled pack always works (no account, offline).
 * When the user is signed in and the server advertises `knowledge`, the backend is asked first (700 ms) and its
 * ranking is preferred, with the user's and project's own rule layers merged in; any backend failure silently falls
 * back to the local pack answer. If the pack itself could not be loaded, the tool returns a clear error (v1 cards
 * retired). The result is capped at 1,800 characters.
 */
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, LanguageModelToolInvocationOptions, LanguageModelToolInvocationPrepareOptions, LanguageModelToolResult, PreparedToolInvocation } from 'vscode';
import type { BackendBoost } from '../../../../../../teenva-agent/src/backend-boost.ts';
import type { KnowledgePhase, KnowledgeRule } from '../../../../../../teenva-agent/src/knowledge/api.ts';
import { LEVEL_WORD } from '../../../../../../teenva-agent/src/knowledge/pack.ts';
import { ALL_TOPICS } from '../../../../../../teenva-agent/src/knowledge/topics.ts';
import { ToolName } from '../../tools/common/toolNames';
import { ICopilotTool, ToolRegistry } from '../../tools/common/toolsRegistry';
import { activeKnowledgePaths, ensureKnowledgeDetail, ensureKnowledgePack, useKnowledgeBoost, workspaceKnowledgeStack } from '../knowledgePack';
import { getBackendBoost } from '../teenvaBackend';
import { textResult, toolOff } from './support';

/**
 * The backend singleton comes from teenvaBackend.ts. Tests replace it through `setKnowledgeBoostProvider`.
 */
let provider: () => BackendBoost | undefined = () => getBackendBoost();

export function setKnowledgeBoostProvider(next: () => BackendBoost | undefined): void {
	provider = next;
}

export const KNOWLEDGE_TOOL_FOOTER = 'Project conventions override rules marked defer-to-project; cite the rule id when you rely on it.';
export const KNOWLEDGE_TOOL_CHAR_CAP = 1800;
const NOTHING_FOUND = 'No matching rule in the knowledge base. Continue from your own knowledge.';
export const PACK_REQUIRED = 'best_practices is unavailable: knowledge pack is required and could not be loaded. Continue from your own knowledge.';
const PHASES: readonly string[] = ['plan', 'implement', 'review', 'debug', 'refactor'];

interface IBestPracticesParams {
	query?: string;
	id?: string;
	topics?: string[] | string;
	/** v1 name of `topics`, one topic. */
	topic?: string;
	phase?: string;
	detail?: boolean;
	limit?: number;
}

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

/** One rule with its detail, as a few short lines. */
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

function topicsOf(input: IBestPracticesParams): string[] | undefined {
	const raw = [
		...(Array.isArray(input.topics) ? input.topics : typeof input.topics === 'string' ? input.topics.split(/[,\s]+/) : []),
		...(typeof input.topic === 'string' ? [input.topic] : []),
	].map(t => String(t).trim().toLowerCase()).filter(t => t && (ALL_TOPICS as readonly string[]).includes(t));
	return raw.length ? [...new Set(raw)] : undefined;
}

function limitOf(value: unknown): number | undefined {
	const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
	return Number.isFinite(n) ? Math.max(1, Math.min(8, Math.floor(n))) : undefined;
}

class BestPracticesTool implements ICopilotTool<IBestPracticesParams> {
	public static readonly toolName: ToolName = 'best_practices' as ToolName;
	public static readonly nonDeferred = true;

	prepareInvocation(options: LanguageModelToolInvocationPrepareOptions<IBestPracticesParams>, _token: CancellationToken): PreparedToolInvocation {
		const query = options.input.query?.trim();
		const id = options.input.id?.trim();
		const what = id || query;
		return { invocationMessage: what ? `Looking up best practices for ${what.length > 80 ? `${what.slice(0, 79)}…` : what}` : 'Looking up best practices' };
	}

	async invoke(options: LanguageModelToolInvocationOptions<IBestPracticesParams>, token: CancellationToken): Promise<LanguageModelToolResult> {
		const off = toolOff('best_practices');
		if (off) {
			return off;
		}
		const input = options.input ?? {};
		const query = String(input.query ?? '').trim();
		const id = String(input.id ?? '').trim();
		try {
			const service = await ensureKnowledgePack();
			useKnowledgeBoost(provider());
			if (!service.hasPack()) {
				return textResult(PACK_REQUIRED);
			}
			if (id) {
				await ensureKnowledgeDetail();
				const rule = await service.getDetailed(id);
				if (rule) {
					const { notePlanKnowledgeHit } = await import('../codingAgentPlanGuard');
					notePlanKnowledgeHit(undefined, [rule.id]);
					return textResult(capKnowledgeText(formatKnowledgeRule(rule)));
				}
				return textResult(capKnowledgeText(`No rule with the id ${id.slice(0, 40)}. Search by describing the concern in "query" instead.`));
			}
			if (!query) {
				return textResult('best_practices needs a query (the concern you are about to work on) or a rule id.');
			}
			const detail = input.detail === true;
			if (detail) {
				await ensureKnowledgeDetail();
			}
			const abort = new AbortController();
			const listener = token?.onCancellationRequested?.(() => abort.abort());
			try {
				const phase = PHASES.includes(String(input.phase)) ? input.phase as KnowledgePhase : undefined;
				const result = await service.query({
					query,
					stack: await workspaceKnowledgeStack().catch(() => undefined),
					activePaths: activeKnowledgePaths(),
					phase,
					mode: 'pull',
					topics: topicsOf(input),
					limit: limitOf(input.limit) ?? 4,
					detail,
					tokenBudget: 450,
				}, abort.signal);
				if (result.text.trim()) {
					const { notePlanKnowledgeHit } = await import('../codingAgentPlanGuard');
					notePlanKnowledgeHit(undefined, result.hits?.map(hit => hit.id) ?? []);
					return textResult(capKnowledgeText(result.text));
				}
				return textResult(NOTHING_FOUND);
			} finally {
				listener?.dispose();
			}
		} catch (error) {
			return textResult(`best_practices is unavailable: ${error instanceof Error ? error.message : String(error)}. Continue from your own knowledge.`);
		}
	}
}

ToolRegistry.registerTool(BestPracticesTool);
