/**
 * Knowledge cards (v1): record shape + strict validator for archaeology / leftover `cards.json` fixtures.
 *
 * Retired as an agent knowledge path: `best_practices` and server search are pack-only. This module remains for
 * schema helpers and unit tests of the local card ranker; product code must not load cards as a pack fallback.
 */

export const KNOWLEDGE_TOPICS = [
	'architecture', 'design-patterns', 'solid', 'performance', 'docs', 'security', 'testing', 'debugging',
	'refactoring', 'api', 'database',
] as const;

export const MAX_CARD_TEXT = 1200;
const MAX_TITLE = 200;
const MAX_TAGS = 40;

export interface KnowledgeCardRecord {
	id: string;
	topic: string;
	title: string;
	text: string;
	tags: string[];
	source: string;
	core?: boolean;
}

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/;

/** A reason the value is not a valid card, or undefined when it is one. */
export function cardProblem(value: unknown): string | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return 'card is not an object';
	}
	const card = value as Record<string, unknown>;
	if (typeof card.id !== 'string' || !ID_PATTERN.test(card.id)) {
		return 'id must be a short slug';
	}
	if (typeof card.topic !== 'string' || !(KNOWLEDGE_TOPICS as readonly string[]).includes(card.topic)) {
		return `${card.id}: unknown topic`;
	}
	if (typeof card.title !== 'string' || !card.title.trim() || card.title.length > MAX_TITLE) {
		return `${card.id}: title must be 1-${MAX_TITLE} characters`;
	}
	if (typeof card.text !== 'string' || !card.text.trim() || card.text.length > MAX_CARD_TEXT) {
		return `${card.id}: text must be 1-${MAX_CARD_TEXT} characters`;
	}
	if (!Array.isArray(card.tags) || card.tags.length > MAX_TAGS || card.tags.some(tag => typeof tag !== 'string' || !tag.trim())) {
		return `${card.id}: tags must be a list of non-empty strings`;
	}
	if (typeof card.source !== 'string' || !card.source.trim()) {
		return `${card.id}: source is required`;
	}
	if (card.core !== undefined && typeof card.core !== 'boolean') {
		return `${card.id}: core must be a boolean`;
	}
	return undefined;
}

export function isKnowledgeCard(value: unknown): value is KnowledgeCardRecord {
	return cardProblem(value) === undefined;
}

export interface ParsedCards {
	cards: KnowledgeCardRecord[];
	/** One message per skipped record (invalid or duplicate id). */
	rejected: string[];
}

/** Keep the valid cards of a parsed JSON value. Bad records and duplicate ids are skipped, never thrown. */
export function parseCards(value: unknown): ParsedCards {
	if (!Array.isArray(value)) {
		return { cards: [], rejected: ['cards file is not a JSON array'] };
	}
	const cards: KnowledgeCardRecord[] = [];
	const rejected: string[] = [];
	const seen = new Set<string>();
	for (const [index, item] of value.entries()) {
		const problem = cardProblem(item);
		if (problem) {
			rejected.push(`#${index}: ${problem}`);
			continue;
		}
		const card = item as KnowledgeCardRecord;
		if (seen.has(card.id)) {
			rejected.push(`#${index}: duplicate id ${card.id}`);
			continue;
		}
		seen.add(card.id);
		cards.push({ id: card.id, topic: card.topic, title: card.title, text: card.text, tags: [...card.tags], source: card.source, core: card.core });
	}
	return { cards, rejected };
}
