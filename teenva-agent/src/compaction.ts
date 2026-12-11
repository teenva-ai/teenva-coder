import type { Message } from './types.ts';

const CHARS_PER_TOKEN = 4;

export function estimateTokens(messages: Message[], system: string): number {
	const messageChars = messages.reduce((sum, message) => sum + message.content.length, 0);
	return Math.ceil((messageChars + system.length) / CHARS_PER_TOKEN);
}

/**
 * Deterministic summary used for overflow recovery. It must not call the model.
 * The latest user message is kept verbatim.
 */
export function compactMessages(messages: Message[]): Message[] {
	let lastUser = -1;
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i].role === 'user') {
			lastUser = i;
			break;
		}
	}
	if (lastUser <= 0) {
		return messages;
	}
	const head = messages.slice(0, lastUser);
	const tail = messages.slice(lastUser);
	const summary = head
		.map(message => `${message.role}: ${message.content.replace(/\s+/g, ' ').slice(0, 240)}`)
		.join('\n');
	return [
		{ role: 'user', content: `<summary>\n${summary}\n</summary>` },
		...tail,
	];
}
