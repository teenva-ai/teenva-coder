/**
 * Limits for a subagent started by `runSubagent`.
 * Research subagents (no `agentName`) are short. Named agents, custom agents and skills keep their own
 * prompt and get the looser limits. Time spent waiting for a GPU slot is left out of the time limit.
 */

export type SubagentKind = 'research' | 'other';

export interface SubagentLimits {
	readonly steps: number;
	readonly toolCalls: number;
	readonly timeMs: number;
	readonly answerChars: number;
}

export const RESEARCH_LIMITS: SubagentLimits = {
	steps: 8,
	toolCalls: 25,
	timeMs: 4 * 60 * 1000,
	answerChars: 4_500,
};

export const OTHER_LIMITS: SubagentLimits = {
	steps: 25,
	toolCalls: Number.POSITIVE_INFINITY,
	timeMs: 10 * 60 * 1000,
	answerChars: Number.POSITIVE_INFINITY,
};

export const RESEARCH_SUBAGENTS_PER_TURN = 4;

const BUILTIN_MODES = new Set(['', 'default', 'agent', 'ask', 'plan', 'edit', 'debug']);

/** True for `runSubagent` with no `agentName`. The workbench then names the subagent after the current mode. */
export function isResearchSubagent(subAgentInvocationId: string | undefined, subAgentName: string | undefined): boolean {
	if (!subAgentInvocationId) {
		return false;
	}
	return BUILTIN_MODES.has((subAgentName ?? '').trim().toLowerCase());
}

export function subagentKind(subAgentInvocationId: string | undefined, subAgentName: string | undefined): SubagentKind | undefined {
	if (!subAgentInvocationId) {
		return undefined;
	}
	return isResearchSubagent(subAgentInvocationId, subAgentName) ? 'research' : 'other';
}

export function limitsFor(kind: SubagentKind): SubagentLimits {
	return kind === 'research' ? RESEARCH_LIMITS : OTHER_LIMITS;
}

/** A research `runSubagent` call is one with no `agentName`. */
export function isResearchSubagentCall(toolName: string, args: string): boolean {
	const bare = toolName.trim().toLowerCase().split(/[./]/).pop() ?? '';
	if (bare !== 'runsubagent' && bare !== 'run_subagent') {
		return false;
	}
	try {
		const parsed = JSON.parse(args) as { agentName?: unknown };
		return typeof parsed.agentName !== 'string' || parsed.agentName.trim() === '';
	} catch {
		return true;
	}
}

export interface ToolTrace {
	readonly name: string;
	readonly args: string;
}

const ANSWER_NOTE = 'Answer now. Give findings with the paths you checked, then what you did not check.';
const TOOLS_CLOSED = 'The tool limit is reached. Do not call tools. Answer with findings and paths, then what you did not check.';

export class SubagentBudget {
	readonly kind: SubagentKind;
	readonly limits: SubagentLimits;
	private steps = 0;
	private tools = 0;
	private waitedMs = 0;
	private asked = false;
	private lastStep = false;
	private readonly startedAt: number;
	private readonly now: () => number;
	private readonly traces: ToolTrace[] = [];

	constructor(kind: SubagentKind, now: () => number = Date.now) {
		this.kind = kind;
		this.limits = limitsFor(kind);
		this.now = now;
		this.startedAt = now();
	}

	noteStep(): void {
		this.steps += 1;
	}

	noteTools(calls: readonly ToolTrace[]): void {
		this.tools += calls.length;
		this.traces.push(...calls);
	}

	noteQueueWait(ms: number): void {
		if (ms > 0) {
			this.waitedMs += ms;
		}
	}

	activeMs(): number {
		return Math.max(0, this.now() - this.startedAt - this.waitedMs);
	}

	/** True when the next model step is the last one allowed before tools close. */
	shouldAskToAnswer(): boolean {
		if (this.asked || this.lastStep) {
			return false;
		}
		const next = this.steps + 1;
		return next >= this.limits.steps || this.tools >= this.limits.toolCalls || this.activeMs() >= this.limits.timeMs;
	}

	markAsked(): string {
		this.asked = true;
		return ANSWER_NOTE;
	}

	atLimit(): boolean {
		return this.steps >= this.limits.steps || this.tools >= this.limits.toolCalls || this.activeMs() >= this.limits.timeMs;
	}

	/** After the limit, tools are refused and one last model step may still answer. */
	toolsClosed(): boolean {
		return this.lastStep || (this.asked && this.atLimit()) || this.atLimit();
	}

	beginLastStep(): void {
		this.lastStep = true;
	}

	inLastStep(): boolean {
		return this.lastStep;
	}

	toolRefusal(): string {
		return TOOLS_CLOSED;
	}

	shorten(text: string): string {
		const visible = text.trim();
		if (visible.length <= this.limits.answerChars) {
			return text;
		}
		return `${visible.slice(0, this.limits.answerChars).trimEnd()}\n\n(Answer shortened.)`;
	}

	fallbackAnswer(fromTask?: string): string {
		if (fromTask && fromTask.trim()) {
			return this.shorten(fromTask);
		}
		const lines = this.traces.slice(0, 25).map(trace => {
			const target = pathFromArgs(trace.args);
			return target ? `- ${trace.name}: ${target}` : `- ${trace.name}`;
		});
		const body = lines.length > 0 ? lines.join('\n') : '- No tool calls were recorded.';
		return this.shorten(`Findings from the tool calls:\n${body}\n\nNot checked: the subagent stopped before it wrote an answer.`);
	}
}

/** Visible answer text over the research limit is cut. Other subagents are left as they are. */
export function shortenSubagentAnswer(text: string, kind: SubagentKind): string {
	return new SubagentBudget(kind).shorten(text);
}

function pathFromArgs(args: string): string {
	try {
		const parsed = JSON.parse(args) as Record<string, unknown>;
		for (const key of ['path', 'filePath', 'uri', 'query', 'pattern']) {
			const value = parsed[key];
			if (typeof value === 'string' && value.trim()) {
				return value.trim().slice(0, 180);
			}
		}
	} catch {
		// The arguments are only a hint for the fallback answer.
	}
	return '';
}

/** How many research subagents this turn may still start. */
export function researchSubagentBlock(started: number): string | undefined {
	if (started < RESEARCH_SUBAGENTS_PER_TURN) {
		return undefined;
	}
	return `This turn already started ${RESEARCH_SUBAGENTS_PER_TURN} research subagents. Continue with the reports you have.`;
}
