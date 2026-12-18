/** Topic names. The v1 cards used 11 topics; the pack has 17. Callers may use either; the engine only knows pack topics. */

export const V1_TO_PACK_TOPICS: Readonly<Record<string, readonly string[]>> = {
	'architecture': ['architecture', 'infra'],
	'design-patterns': ['design-patterns'],
	'solid': ['solid'],
	'performance': ['performance'],
	'docs': ['docs'],
	'security': ['security', 'compliance'],
	'testing': ['testing'],
	'debugging': ['debugging'],
	'refactoring': ['refactoring', 'clean-code'],
	'api': ['api'],
	'database': ['database'],
};

export const PACK_TOPICS: readonly string[] = [
	'accessibility', 'api', 'architecture', 'clean-code', 'compliance', 'database', 'debugging', 'design-patterns', 'docs',
	'infra', 'performance', 'refactoring', 'security', 'seo', 'solid', 'testing', 'ui',
];

/** Every name a caller may pass. */
export const ALL_TOPICS: readonly string[] = [...new Set([...Object.keys(V1_TO_PACK_TOPICS), ...PACK_TOPICS])].sort();

/** v1 names expand to their pack topics; pack names stay; unknown names are dropped. Undefined when nothing is left. */
export function expandTopics(topics: readonly string[] | undefined): string[] | undefined {
	if (!topics?.length) {
		return undefined;
	}
	const out = new Set<string>();
	for (const raw of topics) {
		const t = String(raw).trim().toLowerCase();
		for (const p of V1_TO_PACK_TOPICS[t] ?? (PACK_TOPICS.includes(t) ? [t] : [])) {
			out.add(p);
		}
	}
	return out.size ? [...out] : undefined;
}
