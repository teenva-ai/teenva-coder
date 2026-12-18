/**
 * Curated decision-trace playbooks for optional RAG into the agent turn.
 *
 * Off by default. Enable with TEENVA_DECISION_EXEMPLARS=1|on|true.
 * Budgeted: at most one exemplar, short process steps + anti-patterns.
 */

import playbooks from './decision-exemplars.json' with { type: 'json' };

export interface DecisionExemplar {
	id: string;
	taskClass: string;
	tags: string[];
	match: string[];
	title: string;
	steps: string[];
	antiPatterns: string[];
}

const ALL = playbooks as DecisionExemplar[];

export function decisionExemplarsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
	const raw = (env.TEENVA_DECISION_EXEMPLARS || '').trim().toLowerCase();
	return raw === '1' || raw === 'on' || raw === 'true' || raw === 'yes';
}

function scoreExemplar(text: string, ex: DecisionExemplar): number {
	const lower = text.toLowerCase();
	let score = 0;
	for (const m of ex.match) {
		if (m && lower.includes(m.toLowerCase())) score += 2;
	}
	for (const t of ex.tags) {
		if (t && lower.includes(t.toLowerCase())) score += 1;
	}
	if (ex.taskClass && lower.includes(ex.taskClass.toLowerCase())) score += 1;
	return score;
}

/** Pick the best matching playbook for a user/task prompt, or null if no match. */
export function selectDecisionExemplar(
	query: string,
	opts?: { minScore?: number; catalog?: readonly DecisionExemplar[] }
): DecisionExemplar | null {
	const catalog = opts?.catalog ?? ALL;
	const minScore = opts?.minScore ?? 2;
	let best: DecisionExemplar | null = null;
	let bestScore = 0;
	for (const ex of catalog) {
		const s = scoreExemplar(query, ex);
		if (s > bestScore) {
			bestScore = s;
			best = ex;
		}
	}
	return bestScore >= minScore ? best : null;
}

/** Render one exemplar into a compact system/user hint block. */
export function renderDecisionExemplar(ex: DecisionExemplar): string {
	const steps = ex.steps.map((s, i) => `${i + 1}. ${s}`).join('\n');
	const anti = ex.antiPatterns.map((a) => `- ${a}`).join('\n');
	return [
		'## Decision playbook (process only — adapt to this task)',
		`**${ex.title}** (\`${ex.id}\`)`,
		'### Steps',
		steps,
		'### Avoid',
		anti,
	].join('\n');
}

/**
 * If exemplars are enabled and the query matches a playbook, return the rendered
 * block; otherwise null. Used by harness / session injection.
 */
export function maybeDecisionExemplarBlock(
	query: string,
	env: NodeJS.ProcessEnv = process.env
): string | null {
	if (!decisionExemplarsEnabled(env)) return null;
	const ex = selectDecisionExemplar(query);
	return ex ? renderDecisionExemplar(ex) : null;
}

export function listDecisionExemplars(): readonly DecisionExemplar[] {
	return ALL;
}
