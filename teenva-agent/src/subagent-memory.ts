/**
 * Handoff from a finished subagent to the main agent.
 * New logic stays here so the editor only stores and looks up the task state.
 */

import type { Finding, TaskSnapshot } from './agent-memory/task-state.ts';
import type { ReadEntry } from './agent-memory/read-log.ts';

/** Own key, so a subagent does not share the chat's task state. */
export function subagentMemoryKey(sessionId: string, invocationId: string): string {
	return `${sessionId}::sub::${invocationId}`;
}

export interface SubagentHandoff {
	readonly findings: readonly Pick<Finding, 'text' | 'path' | 'symbol'>[];
	readonly reads: readonly ReadEntry[];
	readonly paths: readonly string[];
}

/** Findings and the read log of a finished subagent. Empty when it recorded nothing. */
export function subagentHandoff(snapshot: Pick<TaskSnapshot, 'findings' | 'reads'> | undefined): SubagentHandoff | undefined {
	if (!snapshot) {
		return undefined;
	}
	const findings = (snapshot.findings ?? []).filter(item => !item.stale).slice(-12).map(item => ({
		text: item.text,
		path: item.path,
		symbol: item.symbol,
	}));
	const reads = (snapshot.reads ?? []).filter(entry => entry.callId !== undefined);
	const paths = [...new Set(reads.map(entry => entry.path))];
	if (findings.length === 0 && paths.length === 0) {
		return undefined;
	}
	return { findings, reads, paths };
}

/** What the main agent is told. Reads are marked as cleared because it has not seen the lines. */
export function subagentHandoffText(handoff: SubagentHandoff): string {
	const lines = ['Subagent notes. The lines it read were not shown here.'];
	if (handoff.findings.length > 0) {
		lines.push('Findings:');
		for (const item of handoff.findings) {
			const where = [item.path, item.symbol].filter(Boolean).join(' ');
			lines.push(`- ${where ? `${where}: ` : ''}${item.text}`);
		}
	}
	if (handoff.paths.length > 0) {
		lines.push(`Read, and cleared: ${handoff.paths.slice(0, 16).join(', ')}${handoff.paths.length > 16 ? ` and ${handoff.paths.length - 16} more` : ''}`);
	}
	return lines.join('\n');
}

/** The answer a subagent gives when it stops without writing one, from its task state. */
export function subagentTaskFallback(handoff: SubagentHandoff | undefined, toolFallback: string): string {
	if (!handoff || (handoff.findings.length === 0 && handoff.paths.length === 0)) {
		return toolFallback;
	}
	const findings = handoff.findings.length > 0
		? handoff.findings.map(item => `- ${[item.path, item.symbol].filter(Boolean).join(' ')}${item.path || item.symbol ? ': ' : ''}${item.text}`).join('\n')
		: '- The subagent recorded no findings.';
	const examined = handoff.paths.length > 0 ? handoff.paths.slice(0, 16).join(', ') : 'none recorded';
	return `Findings from the task state:\n${findings}\n\nExamined: ${examined}\n\nNot checked: the subagent stopped before it wrote an answer.`;
}
