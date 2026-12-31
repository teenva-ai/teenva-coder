import { platformMetadata, type PlatformInfo } from './platform-info.ts';
import type { AgentMode } from './types.ts';

/** What the turn is doing. The server picks sampling and the thinking default from it. */
export type CodingAgentPhase = 'plan' | 'debug' | 'agent' | 'summary';

export interface CodingAgentMetadata {
	client: 'teenva-coder';
	task?: 'context_compaction';
	phase?: CodingAgentPhase;
	/** One conversation, so the server can calibrate its token estimate per session. */
	session_id?: string;
	/** From the `teenva.agent.reasoning` setting. Absent means the server decides. */
	reasoning?: 'on' | 'off';
	/** A server-side prompt addendum version, or `off`. Absent means the server default. */
	prompt_addendum?: string;
	/** The user's terminal platform, so the server can steer the model to matching commands. Each matches ^[a-z0-9._-]{1,32}$. */
	platform?: string;
	/** Linux only. The /etc/os-release ID, or `unknown`. */
	distro?: string;
	os_version?: string;
	arch?: string;
	shell?: string;
	/** Package manager: brew, apt, dnf, ..., or `none`. */
	pkg?: string;
	/** `1` only when running inside WSL. */
	wsl?: string;
	/** Chat mode the editor is in: ask, plan, agent, or debug. */
	mode?: AgentMode;
	/** `1` when the user picked Autopilot. */
	autopilot?: string;
	/** Stable workspace repo id so the server can inject project facts. */
	repo_id?: string;
	/** One id for every request of a turn. The server keeps its additions to the prompt fixed per id. */
	turn_id?: string;
	/** Who sends the request. The server learns standing rules only from `main`. */
	coder_role?: CoderRole;
	/** `1` for a research subagent. The server then leaves out the Agent mode text and the lessons. */
	coder_research?: string;
}

export type CoderRole = 'main' | 'subagent' | 'helper';

export function isCoderRole(value: unknown): value is CoderRole {
	return value === 'main' || value === 'subagent' || value === 'helper';
}

export interface CodingAgentMetadataExtras {
	/** The chat mode name from the editor ("Ask", "Plan", "Debug", "Agent", or a custom mode). */
	modeName?: string;
	sessionId?: string;
	/** The raw `teenva.agent.reasoning` value: `auto`, `on` or `off`. */
	reasoning?: string;
	promptAddendum?: string;
	/** Adds the platform keys. Absent means none are sent. */
	platform?: PlatformInfo;
	/** `autopilot` when the permission level is Autopilot. */
	permissionLevel?: string;
	/** Workspace repo id for project-fact injection. */
	repoId?: string;
	/** Absent means neither `turn_id` nor `coder_role` is sent. */
	turnId?: string;
	coderRole?: CoderRole;
	/** True for `runSubagent` with no agent name. */
	research?: boolean;
}

/** The server phase for a turn: ask and plan think hard and read only, debug likewise, everything else is agent work. */
export function phaseForMode(modeName: string | undefined, summarizing: boolean): CodingAgentPhase {
	if (summarizing) {
		return 'summary';
	}
	const mode = agentModeFromChatMode(modeName);
	return mode === 'ask' || mode === 'plan' ? 'plan' : mode === 'debug' ? 'debug' : 'agent';
}

/**
 * Marks a coding-agent request. The model id is not part of the marker.
 * With `extras` it also names the phase and session, and carries the reasoning setting.
 */
export function codingAgentMetadata(summarizing: boolean, extras?: CodingAgentMetadataExtras): CodingAgentMetadata {
	const metadata: CodingAgentMetadata = summarizing
		? { client: 'teenva-coder', task: 'context_compaction' }
		: { client: 'teenva-coder' };
	if (!extras) {
		return metadata;
	}
	metadata.phase = phaseForMode(extras.modeName, summarizing);
	if (!summarizing) {
		if (extras.modeName?.trim()) {
			metadata.mode = agentModeFromChatMode(extras.modeName);
		}
		if (extras.permissionLevel?.trim().toLowerCase() === 'autopilot') {
			metadata.autopilot = '1';
		}
	}
	if (extras.sessionId) {
		metadata.session_id = extras.sessionId.slice(0, 64);
	}
	const reasoning = extras.reasoning?.trim().toLowerCase();
	if (reasoning === 'on' || reasoning === 'off') {
		metadata.reasoning = reasoning;
	}
	if (extras.promptAddendum && extras.promptAddendum.trim()) {
		metadata.prompt_addendum = extras.promptAddendum.trim().slice(0, 16);
	}
	if (extras.platform) {
		Object.assign(metadata, platformMetadata(extras.platform));
	}
	if (extras.repoId?.trim()) {
		metadata.repo_id = extras.repoId.trim().slice(0, 200);
	}
	if (extras.turnId?.trim()) {
		metadata.turn_id = extras.turnId.trim().slice(0, 64);
		metadata.coder_role = summarizing ? 'helper' : isCoderRole(extras.coderRole) ? extras.coderRole : 'helper';
		if (extras.research) {
			metadata.coder_research = '1';
		}
	}
	return metadata;
}

/**
 * The separate Teenva loop owns the turn only while Copilot's loop is switched off.
 * A subagent invocation is never owned here.
 */
export function teenvaLoopOwnsTurn(model: { id: string; vendor: string; name?: string }, useCopilotLoop: boolean): boolean {
	if (useCopilotLoop) {
		return false;
	}
	return isTeenvaModelSelection(model);
}

/** The built-in Teenva model, however the picker spells its identifier. */
export function isTeenvaModelSelection(model: { id: string; vendor: string; name?: string }): boolean {
	if (model.vendor !== 'customendpoint') {
		return false;
	}
	const id = model.id;
	const leaf = id.includes('/') ? id.slice(id.lastIndexOf('/') + 1) : id;
	return leaf === 'teenva-ai' || model.name === 'Teenva AI';
}

/**
 * Chat mode names from the editor. Edit writes files, so it uses the agent tool set.
 * Anything unrecognized stays on agent, which is the mode that can edit.
 */
export function agentModeFromChatMode(name: string | undefined): AgentMode {
	const normalized = name?.trim().toLowerCase() ?? '';
	if (normalized === 'ask') {
		return 'ask';
	}
	if (normalized === 'plan') {
		return 'plan';
	}
	if (normalized === 'debug') {
		return 'debug';
	}
	return 'agent';
}
