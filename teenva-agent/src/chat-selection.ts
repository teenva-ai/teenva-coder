import type { AgentMode } from './types.ts';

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
