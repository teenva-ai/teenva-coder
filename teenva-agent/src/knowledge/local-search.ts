/**
 * Local ranker for the bundled knowledge cards: BM25 over weighted fields (title and tags count more than the body),
 * stopwords, light stemming, a few natural-language expansions for the phrasings models and people actually use,
 * and an optional topic filter. Pure and deterministic; the index is built once per card set (150 cards: a query
 * costs well under a millisecond).
 */

import type { KnowledgeCardRecord } from './cards.ts';

export interface SearchOptions {
	/** Only cards of these topics. Empty or undefined means every topic. */
	topics?: readonly string[];
	/** Default 4, at most 8. */
	limit?: number;
}

export interface ScoredCard {
	card: KnowledgeCardRecord;
	score: number;
}

const STOPWORDS = new Set((
	'a an and are as at be been but by can could do does did for from had has have how i if in into is it its me my of on or our '
	+ 'should so than that the their them then there these they this those to up us use used using want was we what when where which while who why will with would you your '
	+ 'about also any all each get got make need some such via very just too more most many much new one two'
).split(' '));

const TITLE_WEIGHT = 3;
const TAG_WEIGHT = 3;
const TOPIC_WEIGHT = 2;
const K1 = 1.2;
const B = 0.75;
const EXPANSION_WEIGHT = 0.5;
const FRAGMENT_BONUS = 3;
const MIN_SCORE = 1;
const RELATIVE_CUTOFF = 0.35;

/** Phrasings that do not share words with the card that answers them. The extra terms are searched at half weight. */
const EXPANSIONS: Array<[RegExp, string]> = [
	[/too many (things|responsibilit|jobs|reasons)|does too much|do too much|god (class|object)|huge class|bloated class|class is (huge|too big)/, 'single responsibility srp cohesion'],
	[/n\s*\+\s*1|quer(y|ies) (in|inside|within) (a |the )?loop|loop.{0,30}quer(y|ies)|quer(y|ies).{0,30}loop|one quer(y|ies) per (row|item|record)/, 'n+1 eager loading batch join'],
	[/(sql|quer(y|ies)|database).{0,40}(concatenat|interpolat|string format|f-string|template literal)|(concatenat|interpolat).{0,40}(sql|quer(y|ies))|sql injection/, 'sql injection parameterized prepared statement'],
	[/\b(slow|latency|speed up|faster|bottleneck|optimi[sz]e|optimi[sz]ing)\b/, 'performance profiling benchmark'],
	[/circular (import|dependenc)|import cycle|cyclic (import|dependenc)/, 'circular dependency layers modules'],
	[/\b(flaky|unit tests?|write tests?|test coverage|mocking)\b/, 'testing deterministic'],
	[/api[ _-]?key|password|credential|\bsecret|\btoken\b/, 'secrets credentials'],
	[/\b(readme|docstring|comments?|document(ing|ation)?)\b/, 'documentation readme'],
	[/\b(clean ?up|rename|extract (a )?(function|method)|duplicat|code smell|legacy)\b/, 'refactoring'],
	[/\b(rest|endpoint|http api|status codes?|pagination|versioning)\b/, 'api'],
	[/\b(migration|schema|index(es)?|transaction|sql|orm)\b/, 'database'],
	[/\b(design pattern|factory|strategy|observer|singleton|adapter|decorator)\b/, 'design patterns'],
	[/\b(xss|csrf|auth(entication|orization)?|owasp|vulnerab\w*|sanitiz\w*|cors)\b/, 'security'],
];

export function stem(word: string): string {
	let w = word;
	if (w.length > 4 && w.endsWith('ies')) {
		return `${w.slice(0, -3)}y`;
	}
	if (w.length > 4 && w.endsWith('sses')) {
		return w.slice(0, -2);
	}
	if (w.length > 5 && w.endsWith('ing')) {
		w = w.slice(0, -3);
		if (/([^aeiouls])\1$/.test(w)) {
			w = w.slice(0, -1);
		}
		return w;
	}
	if (w.length > 4 && w.endsWith('ed')) {
		w = w.slice(0, -2);
		if (/([^aeiouls])\1$/.test(w)) {
			w = w.slice(0, -1);
		}
		return w;
	}
	if (w.length > 4 && w.endsWith('es') && /(ch|sh|x|z|s)es$/.test(w)) {
		return w.slice(0, -2);
	}
	if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) {
		return w.slice(0, -1);
	}
	if (w.length > 4 && w.endsWith('ly')) {
		return w.slice(0, -2);
	}
	return w;
}

/** Lowercase, split on punctuation and camelCase, drop stopwords, stem. `n+1` becomes the single token `nplus1`. */
export function tokenize(text: string): string[] {
	const normalised = text
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.toLowerCase()
		.replace(/\bn\s*\+\s*1\b/g, ' nplus1 ');
	const out: string[] = [];
	for (const raw of normalised.split(/[^a-z0-9]+/)) {
		if (raw.length < 2 || STOPWORDS.has(raw)) {
			continue;
		}
		out.push(stem(raw));
	}
	return out;
}

interface Doc {
	card: KnowledgeCardRecord;
	length: number;
	/** Phrases (multi-word or punctuated tags) matched verbatim against the query text. */
	fragments: string[];
}

interface Index {
	docs: Doc[];
	postings: Map<string, Array<{ doc: number; tf: number }>>;
	averageLength: number;
}

const indexes = new WeakMap<readonly KnowledgeCardRecord[], Index>();

function buildIndex(cards: readonly KnowledgeCardRecord[]): Index {
	const docs: Doc[] = [];
	const postings = new Map<string, Array<{ doc: number; tf: number }>>();
	let total = 0;
	for (const card of cards) {
		const counts = new Map<string, number>();
		const add = (tokens: string[], weight: number) => {
			for (const token of tokens) {
				counts.set(token, (counts.get(token) ?? 0) + weight);
			}
		};
		add(tokenize(card.title), TITLE_WEIGHT);
		for (const tag of card.tags) {
			add(tokenize(tag), TAG_WEIGHT);
		}
		add(tokenize(card.topic.replace(/-/g, ' ')), TOPIC_WEIGHT);
		add(tokenize(card.text), 1);
		let length = 0;
		const docIndex = docs.length;
		for (const [token, tf] of counts) {
			length += tf;
			let list = postings.get(token);
			if (!list) {
				list = [];
				postings.set(token, list);
			}
			list.push({ doc: docIndex, tf });
		}
		const fragments = card.tags.map(tag => tag.toLowerCase().replace(/\s+/g, ' ').trim()).filter(tag => tag.length >= 5 && /[^a-z0-9]/.test(tag));
		docs.push({ card, length, fragments });
		total += length;
	}
	return { docs, postings, averageLength: docs.length ? total / docs.length : 1 };
}

function expansionTerms(queryLower: string): string[] {
	const terms: string[] = [];
	for (const [pattern, extra] of EXPANSIONS) {
		if (pattern.test(queryLower)) {
			terms.push(...tokenize(extra));
		}
	}
	return terms;
}

/** Rank `cards` for a free-text query. Deterministic: ties break by id. */
export function searchCards(cards: readonly KnowledgeCardRecord[], query: string, options: SearchOptions = {}): ScoredCard[] {
	const limit = Math.max(1, Math.min(8, Math.floor(options.limit ?? 4)));
	let index = indexes.get(cards);
	if (!index) {
		index = buildIndex(cards);
		indexes.set(cards, index);
	}
	const queryLower = query.toLowerCase().replace(/\s+/g, ' ');
	const weights = new Map<string, number>();
	for (const term of tokenize(query)) {
		weights.set(term, 1);
	}
	const mainTerms = weights.size;
	for (const term of expansionTerms(queryLower)) {
		if (!weights.has(term)) {
			weights.set(term, EXPANSION_WEIGHT);
		}
	}
	const topicFilter = options.topics && options.topics.length ? new Set(options.topics) : undefined;
	const scores = new Map<number, { score: number; matchedMain: number }>();
	const n = index.docs.length;
	let termIndex = 0;
	for (const [term, weight] of weights) {
		const isMain = termIndex++ < mainTerms;
		const list = index.postings.get(term);
		if (!list) {
			continue;
		}
		const idf = Math.log(1 + (n - list.length + 0.5) / (list.length + 0.5));
		for (const { doc, tf } of list) {
			const d = index.docs[doc];
			if (topicFilter && !topicFilter.has(d.card.topic)) {
				continue;
			}
			const part = idf * weight * (tf * (K1 + 1)) / (tf + K1 * (1 - B + B * d.length / index.averageLength));
			const entry = scores.get(doc) ?? { score: 0, matchedMain: 0 };
			entry.score += part;
			if (isMain) {
				entry.matchedMain++;
			}
			scores.set(doc, entry);
		}
	}
	// A tag that is a phrase ("sql injection", "cwe-89", "cannot find module") found verbatim in the query is a strong signal,
	// which is what lets an error string find its debugging card.
	for (let i = 0; i < index.docs.length; i++) {
		const d = index.docs[i];
		if (topicFilter && !topicFilter.has(d.card.topic)) {
			continue;
		}
		if (d.fragments.some(fragment => queryLower.includes(fragment))) {
			const entry = scores.get(i) ?? { score: 0, matchedMain: 0 };
			entry.score += FRAGMENT_BONUS;
			scores.set(i, entry);
		}
	}
	const ranked: ScoredCard[] = [];
	for (const [doc, { score, matchedMain }] of scores) {
		const coverage = mainTerms ? 0.6 + 0.4 * (matchedMain / mainTerms) : 1;
		ranked.push({ card: index.docs[doc].card, score: score * coverage });
	}
	ranked.sort((a, b) => b.score - a.score || (a.card.id < b.card.id ? -1 : a.card.id > b.card.id ? 1 : 0));
	const top = ranked[0]?.score ?? 0;
	if (top < MIN_SCORE) {
		return [];
	}
	return ranked.filter(entry => entry.score >= top * RELATIVE_CUTOFF).slice(0, limit);
}
