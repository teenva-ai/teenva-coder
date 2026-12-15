/**
 * Lightweight local reranker for the coding path.
 * Does not load the web CrossEncoder; boosts symbol/path/term overlap after fusion.
 */

export interface RerankableHit {
	path: string;
	symbol: string;
	startLine: number;
	text: string;
	lane: string;
	score: number;
}

const STOP = new Set([
	'where', 'what', 'how', 'why', 'when', 'which', 'who', 'the', 'and', 'for',
	'we', 'do', 'does', 'did', 'is', 'are', 'to', 'of', 'a', 'an', 'in', 'on', 'our',
]);

/** Re-score fused hits with query–symbol/path/text overlap. Stable when scores tie. */
export function rerankHits<T extends RerankableHit>(query: string, hits: readonly T[], limit = hits.length): T[] {
	const terms = termsOf(query);
	if (hits.length === 0) {
		return [];
	}
	const scored = hits.map((hit, index) => {
		const haystack = `${hit.symbol} ${hit.path} ${hit.text}`.toLowerCase();
		let overlap = 0;
		for (const term of terms) {
			if (hit.symbol.toLowerCase() === term || hit.symbol.toLowerCase().includes(term)) {
				overlap += 3;
			} else if (hit.path.toLowerCase().includes(term)) {
				overlap += 2;
			} else if (haystack.includes(term)) {
				overlap += 1;
			}
		}
		const laneBonus = hit.lane === 'symbol' || hit.lane === 'neural' ? 0.15 : hit.lane === 'fts' ? 0.08 : 0;
		const rerankScore = hit.score * (1 + Math.min(overlap, 12) * 0.08 + laneBonus);
		return { hit, rerankScore, index };
	});
	scored.sort((a, b) => b.rerankScore - a.rerankScore || a.index - b.index);
	return scored.slice(0, limit).map(item => ({ ...item.hit, score: item.rerankScore }));
}

function termsOf(query: string): string[] {
	return query
		.toLowerCase()
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.split(/[^a-z0-9_]+/)
		.map(term => stem(term))
		.filter(term => term.length >= 3 && !STOP.has(term));
}

function stem(term: string): string {
	let text = term;
	if (text.length > 5 && text.endsWith('ing')) {
		text = text.slice(0, -3);
	} else if (text.length > 4 && text.endsWith('ed')) {
		text = text.slice(0, -2);
	} else if (text.length > 4 && text.endsWith('es')) {
		text = text.slice(0, -2);
	} else if (text.length > 4 && text.endsWith('s') && !text.endsWith('ss')) {
		text = text.slice(0, -1);
	}
	if (text.length > 4 && text.endsWith('e')) {
		text = text.slice(0, -1);
	}
	return text;
}
