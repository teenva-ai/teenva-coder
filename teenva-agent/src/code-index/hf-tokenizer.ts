/**
 * Minimal Hugging Face BPE tokenizer for the Scavenge tokenizer.json.
 * Spaces become U+2581, unknown bytes fall back to <0xXX>, and the post-processor adds <bos> and <eos>.
 */

export interface EncodedText {
	ids: number[];
	attention: number[];
}

interface AddedToken {
	id: number;
	content: string;
	special?: boolean;
}

interface TokenizerJson {
	added_tokens?: AddedToken[];
	model?: {
		type?: string;
		vocab?: Record<string, number>;
		merges?: Array<string | [string, string]>;
		unk_token?: string;
		byte_fallback?: boolean;
	};
}

export class HfBpeTokenizer {
	private readonly vocab: Map<string, number>;
	private readonly ranks: Map<string, number>;
	private readonly added: AddedToken[];
	private readonly unk: number;
	private readonly bos = 2;
	private readonly eos = 1;

	constructor(raw: TokenizerJson) {
		const vocab = raw.model?.vocab ?? {};
		this.vocab = new Map(Object.entries(vocab));
		this.ranks = new Map();
		(raw.model?.merges ?? []).forEach((merge, index) => {
			const pair = Array.isArray(merge) ? merge : String(merge).split(' ');
			if (pair.length === 2) {
				this.ranks.set(`${pair[0]} ${pair[1]}`, index);
			}
		});
		this.added = [...(raw.added_tokens ?? [])].sort((left, right) => right.content.length - left.content.length);
		this.unk = this.vocab.get(raw.model?.unk_token ?? '<unk>') ?? 3;
	}

	encode(text: string, maxTokens = 512): EncodedText {
		const pieces = this.splitAdded(text);
		const ids = [this.bos];
		for (const piece of pieces) {
			if (piece.special !== undefined) {
				ids.push(piece.special);
				continue;
			}
			const normalized = piece.text.replace(/ /g, '\u2581');
			for (const part of normalized.split(' ')) {
				if (!part) {
					continue;
				}
				for (const token of this.bpe(part)) {
					const id = this.vocab.get(token);
					ids.push(id ?? this.unk);
				}
			}
		}
		ids.push(this.eos);
		const clipped = ids.slice(0, Math.max(2, maxTokens));
		if (clipped[clipped.length - 1] !== this.eos) {
			clipped[clipped.length - 1] = this.eos;
		}
		return { ids: clipped, attention: clipped.map(() => 1) };
	}

	private splitAdded(text: string): Array<{ text: string; special?: number }> {
		const out: Array<{ text: string; special?: number }> = [];
		let rest = text;
		while (rest.length > 0) {
			let hit: { index: number; token: AddedToken } | undefined;
			for (const token of this.added) {
				const index = rest.indexOf(token.content);
				if (index >= 0 && (!hit || index < hit.index)) {
					hit = { index, token };
				}
			}
			if (!hit) {
				out.push({ text: rest });
				break;
			}
			if (hit.index > 0) {
				out.push({ text: rest.slice(0, hit.index) });
			}
			out.push({ text: hit.token.content, special: hit.token.id });
			rest = rest.slice(hit.index + hit.token.content.length);
		}
		return out;
	}

	private bpe(piece: string): string[] {
		let symbols = this.initialSymbols(piece);
		while (symbols.length > 1) {
			let best = -1;
			let bestRank = Number.POSITIVE_INFINITY;
			for (let index = 0; index < symbols.length - 1; index++) {
				const rank = this.ranks.get(`${symbols[index]} ${symbols[index + 1]}`);
				if (rank !== undefined && rank < bestRank) {
					bestRank = rank;
					best = index;
				}
			}
			if (best < 0) {
				break;
			}
			symbols = [...symbols.slice(0, best), symbols[best] + symbols[best + 1], ...symbols.slice(best + 2)];
		}
		return symbols;
	}

	private initialSymbols(piece: string): string[] {
		const symbols: string[] = [];
		for (const char of piece) {
			if (this.vocab.has(char)) {
				symbols.push(char);
				continue;
			}
			for (const byte of Buffer.from(char, 'utf8')) {
				symbols.push(`<0x${byte.toString(16).toUpperCase().padStart(2, '0')}>`);
			}
		}
		return symbols;
	}
}

export function loadTokenizer(json: string): HfBpeTokenizer {
	return new HfBpeTokenizer(JSON.parse(json) as TokenizerJson);
}
