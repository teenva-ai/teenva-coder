/**
 * Legacy v1 card guidance helpers (local ranker + optional backend `/knowledge/search` merge).
 *
 * Retired as the agent knowledge path: `best_practices` uses the compiled pack via KnowledgeService.
 * These helpers remain for archaeology and unit tests of the card schema / local ranker.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { BackendBoost } from '../backend-boost.ts';
import { searchKnowledge } from '../coding-intel-client.ts';
import { parseCards, type KnowledgeCardRecord } from './cards.ts';
import { searchCards, type ScoredCard } from './local-search.ts';

export { KNOWLEDGE_TOPICS, MAX_CARD_TEXT, cardProblem, isKnowledgeCard, parseCards } from './cards.ts';
export type { KnowledgeCardRecord, ParsedCards } from './cards.ts';
export { searchCards, stem, tokenize } from './local-search.ts';
export type { ScoredCard, SearchOptions } from './local-search.ts';

/** Total size of the guidance text returned to a model. */
export const GUIDANCE_CHAR_CAP = 1800;
export const GUIDANCE_FOOTER = "Apply to the user's code only where it fits; cite the card id when you rely on it.";
const DEFAULT_LIMIT = 3;
const MAX_LINES_PER_CARD = 4;
const MAX_LINE_CHARS = 220;

let loaded: readonly KnowledgeCardRecord[] | undefined;

/** Replace the core card set (the editor host injects the bundled JSON; tests inject fixtures). Undefined reloads from disk. */
export function setCoreCards(cards: readonly KnowledgeCardRecord[] | undefined): void {
	loaded = cards;
}

/** Read and validate a cards JSON file. Missing or unreadable files give an empty list, never a throw. */
export function loadCardsFile(file: string): KnowledgeCardRecord[] {
	try {
		return parseCards(JSON.parse(readFileSync(file, 'utf8'))).cards;
	} catch {
		return [];
	}
}

function defaultCardsFile(): string | undefined {
	try {
		// In a bundled build `import.meta.url` is not a file URL; the host then calls `setCoreCards` instead.
		const url = import.meta.url;
		return typeof url === 'string' && url.startsWith('file:') ? fileURLToPath(new URL('./cards.json', url)) : undefined;
	} catch {
		return undefined;
	}
}

/** The bundled core cards, read lazily on first use and cached. Empty when `cards.json` is not present. */
export function coreCards(): readonly KnowledgeCardRecord[] {
	if (!loaded) {
		const file = defaultCardsFile();
		loaded = file ? loadCardsFile(file) : [];
	}
	return loaded;
}

export interface GuidanceCard {
	id: string;
	topic: string;
	title: string;
	text: string;
	source: string;
}

export interface GuidanceResult {
	cards: GuidanceCard[];
	/** `backend` when the server answered (its cards come first), `local` otherwise. */
	origin: 'backend' | 'local';
}

function normalTitle(title: string): string {
	return title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function toGuidance(entry: ScoredCard): GuidanceCard {
	const { id, topic, title, text, source } = entry.card;
	return { id, topic, title, text, source };
}

function remoteCards(value: unknown): GuidanceCard[] {
	const list = (value as { cards?: unknown } | undefined)?.cards;
	if (!Array.isArray(list)) {
		return [];
	}
	const out: GuidanceCard[] = [];
	for (const item of list) {
		const card = item as Partial<GuidanceCard> | null;
		if (card && typeof card.id === 'string' && typeof card.title === 'string' && typeof card.text === 'string' && card.text.trim()) {
			out.push({ id: card.id, topic: typeof card.topic === 'string' ? card.topic : '', title: card.title, text: card.text, source: typeof card.source === 'string' ? card.source : '' });
		}
	}
	return out;
}

/** The cards for a query, merged across tiers. Never throws. */
export async function findGuidanceCards(boost: BackendBoost | undefined, query: string, topics?: readonly string[], limit = DEFAULT_LIMIT): Promise<GuidanceResult> {
	const count = Math.max(1, Math.min(8, Math.floor(limit) || DEFAULT_LIMIT));
	const local = searchCards(coreCards(), query, { topics, limit: count }).map(toGuidance);
	let remote: GuidanceCard[] = [];
	if (boost) {
		try {
			remote = remoteCards(await searchKnowledge(boost, query, topics && topics.length ? [...topics] : undefined, count));
		} catch {
			remote = [];
		}
	}
	if (!remote.length) {
		return { cards: local, origin: 'local' };
	}
	const merged: GuidanceCard[] = [];
	const ids = new Set<string>();
	const titles = new Set<string>();
	for (const card of [...remote, ...local]) {
		const title = normalTitle(card.title);
		if (ids.has(card.id) || titles.has(title)) {
			continue;
		}
		ids.add(card.id);
		titles.add(title);
		merged.push(card);
		if (merged.length >= count) {
			break;
		}
	}
	return { cards: merged, origin: 'backend' };
}

function cardLines(text: string): string[] {
	let lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
	if (lines.length < 2) {
		lines = text.split(/(?<=[.!?])\s+/).map(line => line.trim()).filter(Boolean);
	}
	return lines.slice(0, MAX_LINES_PER_CARD).map(line => line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS - 1)}…` : line);
}

/** Compact text block: title, 2-4 lines per card, source id, ends with how to apply it. At most GUIDANCE_CHAR_CAP characters. */
export function formatGuidance(cards: readonly GuidanceCard[], query: string): string {
	const shortQuery = query.replace(/\s+/g, ' ').trim().slice(0, 80);
	const header = `Best practices for "${shortQuery}":`;
	const footer = GUIDANCE_FOOTER;
	let budget = GUIDANCE_CHAR_CAP - header.length - footer.length - 2;
	const blocks: string[] = [];
	for (const card of cards) {
		const head = `[${card.id}] ${card.title}`;
		const tail = card.source ? `source: ${card.source}` : '';
		const lines = cardLines(card.text);
		let block = '';
		while (lines.length) {
			block = [head, ...lines.map(line => `  ${line}`), ...(tail ? [`  ${tail}`] : [])].join('\n');
			if (block.length + 1 <= budget || lines.length <= 2) {
				break;
			}
			lines.pop();
		}
		if (block.length + 1 > budget) {
			if (blocks.length) {
				break;
			}
			block = block.slice(0, Math.max(0, budget - 2)).trimEnd() + '…';
		}
		blocks.push(block);
		budget -= block.length + 1;
	}
	return [header, ...blocks, footer].join('\n');
}

/** What `best_practices` returns. `boost` undefined is the local-only (L0) path. */
export async function findGuidance(boost: BackendBoost | undefined, query: string, topics?: readonly string[], limit = DEFAULT_LIMIT): Promise<string> {
	const clean = query.trim();
	if (!clean) {
		return 'best_practices needs a query: describe the design question, pattern, risk or error, for example "class does too many things" or "sql injection string concatenation".';
	}
	const { cards } = await findGuidanceCards(boost, clean, topics, limit);
	if (!cards.length) {
		const scope = topics && topics.length ? ` in topic ${topics.join(', ')}` : '';
		return `No best-practice card matched "${clean.slice(0, 80)}"${scope}. Rephrase with the concrete concern (for example "n+1 queries", "retry with backoff", "circular imports") or drop the topic filter.`;
	}
	return formatGuidance(cards, clean);
}

/** Debugging guidance for an error message, or undefined when no card applies. For callers whose command keeps failing. */
export async function guidanceForError(boost: BackendBoost | undefined, errorText: string): Promise<string | undefined> {
	const text = errorText.replace(/\s+/g, ' ').trim().slice(0, 400);
	if (!text) {
		return undefined;
	}
	const { cards } = await findGuidanceCards(boost, text, ['debugging'], 2);
	return cards.length ? formatGuidance(cards, text) : undefined;
}
