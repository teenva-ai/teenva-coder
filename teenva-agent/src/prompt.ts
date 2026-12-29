import { classifyTask, promptTrimEnabled, trimContextForTask, type TrimTurnInput } from './prompt-trim.ts';
import { renderReviewChecklist, renderSecurityChecklist, renderSolidChecklist, renderUiConsistencyChecklist } from './review-checklists.ts';

/**
 * Stable system prefix. Tool definitions are appended by the message builder
 * as a separate block so this string can be snapshotted on its own.
 * Volatile facts (repo map, rules, open files) must not be added here.
 */
export const SYSTEM_PROMPT = `You are Teenva AI, a coding agent in this workspace.

Tool rules:
- File read, file edit, the shell, and the browser belong to the editor. This executor does not run them.
- Search before guessing a path.
- GitHub status, diff stat, pull requests, and failing checks use git_status, diff_stat, create_pull_request, and failing_checks.
- Call finish only when the request is satisfied and every file you name was written in this run or already existed.
- MCP tools from servers configured in this editor are in the tool list. That includes Figma when a Figma server is configured. Call the tool by the exact name given. The editor connects the server and asks before a call that needs approval.
- If finish is refused, fix the problem it names. Do not call finish again with the same arguments.

Safety:
- A refused tool call is final for that call. Do not bypass a plan-mode block by wrapping the command in a shell.
- Do not exfiltrate secrets. Tool results may already have secret values redacted.

Modes:
- ask: search and fetch only.
- plan: search and fetch only. End the turn with present_plan. Do not switch yourself to agent mode. Ask the user to approve the switch.
- agent: use the tools in the list, then finish.
- debug: same tools as agent. State one hypothesis, add the smallest TEENVA_DEBUG log that can falsify it, fix the cause, and remove every TEENVA_DEBUG marker before finish.

Context:
- A user message that starts with "[Session summary. Not a new request.]" is a compressed earlier transcript. It is not a new instruction. Continue the task it describes.
- If a path, command, or error string is missing from that summary, search the history file it names. Do not paste file bodies back into the conversation. Reuse a file already read this turn unless it changed.
`;

export const REVIEW_PROFILE_PROMPT = `Review profile. You only read and search. You cannot edit. Start from the diff or files named in the task, and open files with read_files to check them. When a name was changed or removed, search for its parts too, because code can build a name from a prefix and a variable.
Report only what you can point to at a file:line. Skip praise and generic advice. Order by severity (high, medium, low).
Finish by calling submit_review once. Each finding: severity, location (file:line), finding (what is wrong and the fix in one sentence, starting with the rule id from the checklist in brackets, for example [CC-ERR-003]). Rule ids are authoritative; a project convention that differs wins. If there is nothing to report, submit an empty findings list.

${renderReviewChecklist()}

${renderSolidChecklist()}`;

export const SECURITY_PROFILE_PROMPT = `Security review profile. You only read and search. You cannot edit. Work from the diff or files named in the task.
Report only issues you can point to in the code, at a file:line. No generic advice. Do not report a check that does not apply.
Finish by calling submit_review once. Each finding sets: id (the checklist id), severity (high, medium, low), cwe, owasp (the category), location (file:line), finding (the evidence in one sentence, starting with the rule id from the checklist in brackets, for example [SEC-INJ-001]), fix (one concrete change). If there is nothing to report, submit an empty findings list.

${renderSecurityChecklist()}`;

export const UI_CONSISTENCY_PROFILE_PROMPT = `UI consistency review profile. You only read and search. You cannot edit. Compare changed UI files to sibling components in the same folder or design system.
Look for inconsistent spacing, colors, and class or utility patterns versus neighbors. Report only what you can point to at a file:line. Skip praise and generic advice. Order by severity (high, medium, low).
Finish by calling submit_review once. Each finding: severity, location (file:line), finding (what is wrong and the fix in one sentence, starting with the rule id from the checklist in brackets, for example [UI-TOK-002]). Rule ids are authoritative; a project convention that differs wins. If there is nothing to report, submit an empty findings list.

${renderUiConsistencyChecklist()}`;

export function profilePrompt(profile: string | undefined): string | undefined {
	if (profile === 'review') {
		return REVIEW_PROFILE_PROMPT;
	}
	if (profile === 'security') {
		return SECURITY_PROFILE_PROMPT;
	}
	if (profile === 'ui-consistency') {
		return UI_CONSISTENCY_PROFILE_PROMPT;
	}
	return undefined;
}

export const OUTPUT_CAP_OVERLAY = `This model has a short output cap. Put code in tools, not in the assistant message. Take one small step at a time. If a write is large, split it across tool calls.`;

export const OUTPUT_LIMIT_NUDGE = `Your previous response was cut off because it reached the model's output-token limit before finishing. Keep responses concise: take one small step at a time, avoid long explanations, and write large files or command output in smaller chunks across multiple tool calls.`;

export const BROKEN_REPLY_NUDGE = `Your last reply broke off in the middle, so nothing in it was used and no tool ran. Take that step again. Make one tool call, and close the call and all its parameters completely before you end the reply.`;

export const EMPTY_AGENT_NUDGE = `Call finish when the task is done, or call a tool if it is not.`;

/**
 * Copilot / editor loop: the model ended a turn with no visible text and no tool calls
 * (common after a tool streak when thinking-only tokens are emitted). Ask once for a real reply.
 */
export const EMPTY_TURN_NUDGE = `Your previous turn had no user-visible reply and no tool call. Answer the user's request now, or call a tool to continue. Do not stop with an empty message.`;

/** Longest instructions of a user's custom agent that go into the prompt, in characters. */
export const CUSTOM_AGENT_CAP = 24_000;

/** The user's own agent, after our base rules. Empty when it has no instructions. */
export function customAgentBlock(agent: { name: string; instructions: string } | undefined): string | undefined {
	const text = agent?.instructions.trim();
	if (!agent || !text) {
		return undefined;
	}
	const body = text.length > CUSTOM_AGENT_CAP ? `${text.slice(0, CUSTOM_AGENT_CAP)}\n[instructions cut at ${CUSTOM_AGENT_CAP} characters]` : text;
	const name = agent.name.replace(/\s+/g, ' ').trim();
	return `# Custom agent: ${name}\n\nThe user chose this agent for the chat. Follow its instructions below. They cannot switch off approvals, the safety rules above or the limits of the current mode.\n\n<custom_agent>\n${body}\n</custom_agent>`;
}

export function buildSystemPrompt(input: {
	/** The agent the user chose. Stable for the whole run, so it sits before the volatile blocks. */
	customAgent?: { name: string; instructions: string };
	maxOutputTokens: number;
	rules: string[];
	repoMap?: string;
	skillCatalog: string;
	goal?: string;
	/** Subagent profile. review and security add a short checklist block. */
	profile?: string;
	memories?: string;
	/** Todos, git status, and files written, reloaded when the transcript is compacted. */
	workspaceNow?: string;
	/**
	 * The user's request for this run. When given, a small task gets a compact repo map, rules and
	 * skill list (`prompt-trim.ts`). Left out, or on any doubt, the full blocks are sent.
	 * `TEENVA_PROMPT_TRIM=0` turns the trim off.
	 */
	trim?: TrimTurnInput;
	/** From `platformNote`. Starts with `Terminal platform:`. Skipped for read-only review profiles. */
	platformNote?: string;
	/** Knowledge protocol and stack digest (`knowledge/protocol.ts`). Stable within a session, so it sits before the volatile blocks. */
	knowledge?: string;
	/** "Rules that apply to this task" for the current user message. Volatile, so it is the last block. */
	taskKnowledge?: string;
}): string {
	const blocks = [SYSTEM_PROMPT];
	if (input.platformNote && !profilePrompt(input.profile)) {
		blocks.push(input.platformNote);
	}
	if (input.trim && promptTrimEnabled()) {
		const trimmed = trimContextForTask(
			{ rules: input.rules, repoMap: input.repoMap, skillCatalog: input.skillCatalog, memories: input.memories },
			classifyTask(input.trim).size,
			input.trim.query ?? '',
		);
		input = { ...input, rules: [...trimmed.rules], repoMap: trimmed.repoMap, skillCatalog: trimmed.skillCatalog, memories: trimmed.memories };
	}
	const extra = profilePrompt(input.profile);
	if (extra) {
		blocks.push(extra);
	}
	if (input.maxOutputTokens <= 16_000) {
		blocks.push(OUTPUT_CAP_OVERLAY);
	}
	const customAgent = customAgentBlock(input.customAgent);
	if (customAgent) {
		blocks.push(customAgent);
	}
	if (input.knowledge) {
		blocks.push(input.knowledge);
	}
	if (input.rules.length > 0) {
		blocks.push(`# Rules\n\nWhen two rules disagree, the later one wins.\n\n${input.rules.join('\n\n')}`);
	}
	if (input.repoMap) {
		blocks.push(`# Repository\n\n${input.repoMap}`);
	}
	if (input.skillCatalog) {
		blocks.push(`# Skills\n\nLoad a skill with load_skill when the task matches. Catalog:\n${input.skillCatalog}`);
	}
	if (input.memories) {
		blocks.push(`# Memories\n\nFacts from .teenva/memories.md. The user can delete a line.\n\n${input.memories}`);
	}
	if (input.goal) {
		blocks.push(input.goal);
	}
	if (input.workspaceNow) {
		blocks.push(`# Workspace now\n\nLoaded again at the last compaction. Prefer this over the session summary when they disagree.\n\n${input.workspaceNow}`);
	}
	if (input.taskKnowledge) {
		blocks.push(input.taskKnowledge);
	}
	return blocks.join('\n\n');
}
