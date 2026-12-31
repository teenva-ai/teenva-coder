/** The upsert wire format shared with the teenva-web mirror (schema version 4). */

import { normalizeSymbolKind } from './symbol-kind.ts';
import type { CodeIndexUpsertResult } from './store.ts';

export const CODE_INDEX_WIRE_VERSION = '4';

export function toWireFile(item: CodeIndexUpsertResult): Record<string, unknown> {
	return {
		path: item.path,
		content_hash: item.contentHash,
		embedder: item.neuralVectors && item.neuralVectors.length > 0 ? 'scavenge-270m-v2' : undefined,
		symbols: item.symbols.map(symbol => ({
			name: symbol.name,
			// The local index keeps the parser's node type; the server only knows the normalized kinds.
			kind: normalizeSymbolKind(symbol.kind),
			start_line: symbol.startLine,
			end_line: symbol.endLine,
			parent: symbol.parent ?? '',
			signature: (symbol.signature ?? '').slice(0, 300),
			doc: (symbol.doc ?? '').slice(0, 400),
			exported: symbol.exported === true,
		})),
		packages: (item.packages ?? []).map(entry => ({ name: entry.name, version: entry.version, kind: entry.kind, ecosystem: entry.ecosystem })),
		endpoints: (item.endpoints ?? []).map(entry => ({
			method: entry.method,
			route: entry.route,
			handler: entry.handler,
			handler_line: entry.handlerLine,
			request_model: entry.requestModel,
			response_model: entry.responseModel,
			start_line: entry.startLine,
		})),
		db_columns: (item.dbColumns ?? []).map(entry => ({
			table: entry.table,
			column: entry.column,
			type: entry.type,
			nullable: entry.nullable,
			primary_key: entry.primaryKey,
			references_table: entry.refTable,
			references_column: entry.refColumn,
			start_line: entry.startLine,
		})),
		chunks: item.chunks.map(chunk => {
			const neural = (item.neuralVectors ?? []).find(entry => entry.symbol === chunk.symbol && entry.startLine === chunk.startLine);
			return {
				symbol: chunk.symbol,
				start_line: chunk.startLine,
				text: chunk.text,
				hash_vec: chunk.vector,
				neural_vec: neural?.vector,
			};
		}),
		imports: (item.imports ?? []).map(entry => ({
			imported: entry.imported,
			resolved: entry.resolved,
			kind: entry.kind,
			start_line: entry.startLine,
		})),
		refs: (item.refs ?? []).map(entry => ({
			name: entry.name,
			kind: entry.kind,
			start_line: entry.startLine,
		})),
	};
}
