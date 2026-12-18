/**
 * Database column extraction: SQL (CREATE and ALTER TABLE), Prisma, Drizzle, SQLAlchemy, Django, TypeORM, Alembic.
 * Reads names, types, nullability, primary keys and foreign keys. Regex and bracket matching, no SQL parser.
 */

import type { ExtractedColumn } from './types.ts';

function lineOf(content: string, index: number): number {
	let line = 1;
	for (let i = 0; i < index && i < content.length; i++) {
		if (content.charCodeAt(i) === 10) {
			line++;
		}
	}
	return line;
}

/** Index of the bracket that closes the one at `open`, or -1. Skips quoted strings. */
export function matchingBracket(text: string, open: number): number {
	const pairs: Record<string, string> = { '(': ')', '{': '}', '[': ']' };
	const opener = text[open];
	const closer = pairs[opener];
	if (!closer) {
		return -1;
	}
	let depth = 0;
	let quote = '';
	for (let i = open; i < text.length; i++) {
		const ch = text[i];
		if (quote) {
			if (ch === '\\') {
				i++;
			} else if (ch === quote) {
				quote = '';
			}
			continue;
		}
		if (ch === '"' || ch === "'" || ch === '`') {
			quote = ch;
		} else if (ch === opener) {
			depth++;
		} else if (ch === closer) {
			depth--;
			if (depth === 0) {
				return i;
			}
		}
	}
	return -1;
}

/** Split on `separator` outside brackets and quotes. */
export function splitTopLevel(text: string, separator = ','): string[] {
	const parts: string[] = [];
	let depth = 0;
	let quote = '';
	let start = 0;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (quote) {
			if (ch === '\\') {
				i++;
			} else if (ch === quote) {
				quote = '';
			}
			continue;
		}
		if (ch === '"' || ch === "'" || ch === '`') {
			quote = ch;
		} else if (ch === '(' || ch === '{' || ch === '[') {
			depth++;
		} else if (ch === ')' || ch === '}' || ch === ']') {
			depth--;
		} else if (ch === separator && depth === 0) {
			parts.push(text.slice(start, i));
			start = i + 1;
		}
	}
	parts.push(text.slice(start));
	return parts.map(part => part.trim()).filter(Boolean);
}

function unquote(name: string): string {
	return name.replace(/^[`"'[]|[`"'\]]$/g, '').replace(/^[`"'[]|[`"'\]]$/g, '');
}

function column(table: string, name: string, patch: Partial<ExtractedColumn>, startLine: number): ExtractedColumn {
	return { table, column: name, type: '', nullable: true, primaryKey: false, refTable: '', refColumn: '', startLine, ...patch };
}

export function extractColumns(filePath: string, content: string, language: string): ExtractedColumn[] {
	const lower = filePath.toLowerCase();
	const out: ExtractedColumn[] = [];
	if (language === 'sql' || lower.endsWith('.sql')) {
		out.push(...sqlColumns(content));
	}
	if (language === 'prisma' || lower.endsWith('.prisma')) {
		out.push(...prismaColumns(content));
	}
	if (language === 'typescript' || language === 'javascript') {
		out.push(...drizzleColumns(content), ...typeormColumns(content));
	}
	if (language === 'python') {
		out.push(...sqlalchemyColumns(content), ...djangoColumns(content), ...alembicColumns(content));
	}
	return out.slice(0, 2_000);
}

// SQL ------------------------------------------------------------------------------------------------------------

const SQL_TABLE_LEVEL = /^(?:CONSTRAINT|PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE|CHECK|INDEX|KEY|EXCLUDE|FULLTEXT|LIKE)\b/i;
const SQL_REFERENCES = /REFERENCES\s+["`]?([\w.]+)["`]?\s*(?:\(\s*["`]?(\w+)["`]?\s*\))?/i;

function sqlColumns(content: string): ExtractedColumn[] {
	const out: ExtractedColumn[] = [];
	for (const match of content.matchAll(/CREATE\s+(?:TEMP(?:ORARY)?\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`[]?([\w.]+)["`\]]?\s*\(/gi)) {
		const table = match[1];
		const open = (match.index ?? 0) + match[0].length - 1;
		const close = matchingBracket(content, open);
		if (close < 0) {
			continue;
		}
		const startLine = lineOf(content, match.index ?? 0);
		const columns = new Map<string, ExtractedColumn>();
		const tableLevel: string[] = [];
		for (const part of splitTopLevel(content.slice(open + 1, close))) {
			if (SQL_TABLE_LEVEL.test(part)) {
				tableLevel.push(part);
				continue;
			}
			const head = /^["`[]?(\w+)["`\]]?\s+([\w]+(?:\s*\([^)]*\))?(?:\s+(?:UNSIGNED|VARYING|PRECISION|WITH(?:OUT)?\s+TIME\s+ZONE))*)/i.exec(part);
			if (!head) {
				continue;
			}
			const primaryKey = /PRIMARY\s+KEY/i.test(part);
			const reference = SQL_REFERENCES.exec(part);
			columns.set(head[1].toLowerCase(), column(table, head[1], {
				type: head[2].replace(/\s+/g, ' ').trim(),
				nullable: !/NOT\s+NULL/i.test(part) && !primaryKey,
				primaryKey,
				refTable: reference?.[1] ?? '',
				refColumn: reference?.[2] ?? (reference ? 'id' : ''),
			}, startLine));
		}
		for (const part of tableLevel) {
			applySqlTableConstraint(columns, part);
		}
		out.push(...columns.values());
	}
	for (const match of content.matchAll(/ALTER\s+TABLE\s+(?:ONLY\s+)?(?:IF\s+EXISTS\s+)?["`[]?([\w.]+)["`\]]?\s+([^;]+);/gi)) {
		const table = match[1];
		const startLine = lineOf(content, match.index ?? 0);
		for (const action of splitTopLevel(match[2])) {
			const add = /^ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(?!CONSTRAINT|PRIMARY|FOREIGN|UNIQUE|CHECK|INDEX|KEY)["`[]?(\w+)["`\]]?\s+([\w]+(?:\s*\([^)]*\))?)(.*)$/is.exec(action);
			if (add) {
				const reference = SQL_REFERENCES.exec(add[3]);
				out.push(column(table, add[1], {
					type: add[2].trim(),
					nullable: !/NOT\s+NULL/i.test(add[3]),
					primaryKey: /PRIMARY\s+KEY/i.test(add[3]),
					refTable: reference?.[1] ?? '',
					refColumn: reference?.[2] ?? (reference ? 'id' : ''),
				}, startLine));
				continue;
			}
			const foreign = /FOREIGN\s+KEY\s*\(\s*["`]?(\w+)["`]?\s*\)\s*REFERENCES\s+["`]?([\w.]+)["`]?\s*(?:\(\s*["`]?(\w+)["`]?\s*\))?/i.exec(action);
			if (foreign) {
				out.push(column(table, foreign[1], { refTable: foreign[2], refColumn: foreign[3] ?? 'id' }, startLine));
			}
		}
	}
	return out;
}

function applySqlTableConstraint(columns: Map<string, ExtractedColumn>, part: string): void {
	const primary = /PRIMARY\s+KEY\s*\(([^)]*)\)/i.exec(part);
	if (primary) {
		for (const name of primary[1].split(',')) {
			const found = columns.get(unquote(name.trim()).toLowerCase());
			if (found) {
				found.primaryKey = true;
				found.nullable = false;
			}
		}
	}
	const foreign = /FOREIGN\s+KEY\s*\(([^)]*)\)\s*REFERENCES\s+["`]?([\w.]+)["`]?\s*(?:\(([^)]*)\))?/i.exec(part);
	if (foreign) {
		const names = foreign[1].split(',').map(item => unquote(item.trim()));
		const targets = (foreign[3] ?? '').split(',').map(item => unquote(item.trim()));
		names.forEach((name, index) => {
			const found = columns.get(name.toLowerCase());
			if (found) {
				found.refTable = foreign[2];
				found.refColumn = targets[index] || 'id';
			}
		});
	}
}

// Prisma ---------------------------------------------------------------------------------------------------------

const PRISMA_SCALARS = new Set(['String', 'Int', 'BigInt', 'Float', 'Decimal', 'Boolean', 'DateTime', 'Json', 'Bytes']);

function prismaColumns(content: string): ExtractedColumn[] {
	const out: ExtractedColumn[] = [];
	for (const match of content.matchAll(/(?:^|\n)\s*model\s+(\w+)\s*\{/g)) {
		const table = match[1];
		const open = (match.index ?? 0) + match[0].length - 1;
		const close = matchingBracket(content, open);
		if (close < 0) {
			continue;
		}
		const bodyStart = lineOf(content, open);
		const columns = new Map<string, ExtractedColumn>();
		const relations: Array<{ fields: string[]; references: string[]; target: string }> = [];
		content.slice(open + 1, close).split('\n').forEach((raw, offset) => {
			const line = raw.replace(/\/\/.*$/, '').trim();
			const field = /^(\w+)\s+(\w+)(\[\])?(\?)?\s*(.*)$/.exec(line);
			if (!field || line.startsWith('@@')) {
				return;
			}
			const [, name, type, list, optional, attributes] = field;
			const relation = /@relation\s*\(([^)]*)\)/.exec(attributes);
			if (!PRISMA_SCALARS.has(type)) {
				const fields = /fields\s*:\s*\[([^\]]*)\]/.exec(relation?.[1] ?? '');
				const references = /references\s*:\s*\[([^\]]*)\]/.exec(relation?.[1] ?? '');
				if (fields && references) {
					relations.push({
						fields: fields[1].split(',').map(item => item.trim()).filter(Boolean),
						references: references[1].split(',').map(item => item.trim()).filter(Boolean),
						target: type,
					});
				}
				return;
			}
			columns.set(name, column(table, name, {
				type: type + (list ? '[]' : ''),
				nullable: Boolean(optional),
				primaryKey: /@id\b/.test(attributes),
			}, bodyStart + offset + 1));
		});
		for (const relation of relations) {
			relation.fields.forEach((fieldName, index) => {
				const found = columns.get(fieldName);
				if (found) {
					found.refTable = relation.target;
					found.refColumn = relation.references[index] ?? 'id';
				}
			});
		}
		out.push(...columns.values());
	}
	return out;
}

// Drizzle --------------------------------------------------------------------------------------------------------

function drizzleColumns(content: string): ExtractedColumn[] {
	const out: ExtractedColumn[] = [];
	for (const match of content.matchAll(/(?:pg|sqlite|mysql|mssql)Table\s*\(\s*['"]([^'"]+)['"]\s*,\s*\{/g)) {
		const table = match[1];
		const open = (match.index ?? 0) + match[0].length - 1;
		const close = matchingBracket(content, open);
		if (close < 0) {
			continue;
		}
		const startLine = lineOf(content, match.index ?? 0);
		for (const entry of splitTopLevel(content.slice(open + 1, close))) {
			const field = /^(\w+)\s*:\s*(\w+)\s*\(\s*(?:['"]([^'"]+)['"])?([\s\S]*)$/.exec(entry);
			if (!field) {
				continue;
			}
			const rest = field[4];
			const reference = /\.references\s*\(\s*\(\)\s*=>\s*(\w+)\.(\w+)/.exec(rest);
			out.push(column(table, field[3] ?? field[1], {
				type: field[2],
				nullable: !/\.notNull\s*\(/.test(rest) && !/\.primaryKey\s*\(/.test(rest),
				primaryKey: /\.primaryKey\s*\(/.test(rest),
				refTable: reference?.[1] ?? '',
				refColumn: reference?.[2] ?? '',
			}, startLine));
		}
	}
	return out;
}

// TypeORM --------------------------------------------------------------------------------------------------------

function typeormColumns(content: string): ExtractedColumn[] {
	const out: ExtractedColumn[] = [];
	for (const match of content.matchAll(/@Entity\s*\(\s*(?:['"]([^'"]*)['"])?[^)]*\)\s*(?:export\s+)?(?:default\s+)?class\s+(\w+)[^{]*\{/g)) {
		const table = match[1] || match[2];
		const open = (match.index ?? 0) + match[0].length - 1;
		const close = matchingBracket(content, open);
		if (close < 0) {
			continue;
		}
		const body = content.slice(open + 1, close);
		const baseLine = lineOf(content, open);
		const decorated = /((?:@\w+\s*(?:\([^)]*\))?\s*)+)(?:public\s+|private\s+|readonly\s+)*(\w+)[!?]?\s*:\s*([\w.<>\[\]| ]+?)\s*[;=\n]/g;
		for (const field of body.matchAll(decorated)) {
			const decorators = field[1];
			const kind = /@(PrimaryGeneratedColumn|PrimaryColumn|Column|CreateDateColumn|UpdateDateColumn|ManyToOne|OneToOne)\b/.exec(decorators)?.[1];
			if (!kind) {
				continue;
			}
			const name = field[2];
			const startLine = baseLine + lineOf(body, field.index ?? 0) - 1;
			if (kind === 'ManyToOne' || kind === 'OneToOne') {
				const target = /\(\s*\)\s*=>\s*(\w+)/.exec(decorators)?.[1] ?? field[3].trim();
				out.push(column(table, `${name}Id`, { type: 'relation', refTable: target, refColumn: 'id' }, startLine));
				continue;
			}
			out.push(column(table, name, {
				type: /@Column\s*\(\s*['"]([\w ]+)['"]/.exec(decorators)?.[1] ?? field[3].trim(),
				nullable: /nullable\s*:\s*true/.test(decorators),
				primaryKey: kind.startsWith('Primary'),
			}, startLine));
		}
	}
	return out;
}

// SQLAlchemy ------------------------------------------------------------------------------------------------------

function classBlocks(content: string): Array<{ name: string; bases: string; body: string; startLine: number }> {
	const blocks: Array<{ name: string; bases: string; body: string; startLine: number }> = [];
	const lines = content.split('\n');
	for (let i = 0; i < lines.length; i++) {
		const head = /^class\s+(\w+)\s*\(([^)]*)\)\s*:/.exec(lines[i]);
		if (!head) {
			continue;
		}
		let end = i + 1;
		while (end < lines.length && (lines[end].trim() === '' || /^\s/.test(lines[end]))) {
			end++;
		}
		blocks.push({ name: head[1], bases: head[2], body: lines.slice(i + 1, end).join('\n'), startLine: i + 1 });
		i = end - 1;
	}
	return blocks;
}

function sqlalchemyColumns(content: string): ExtractedColumn[] {
	if (!/sqlalchemy|Mapped\[|declarative_base|DeclarativeBase/.test(content)) {
		return [];
	}
	const out: ExtractedColumn[] = [];
	for (const block of classBlocks(content)) {
		const tableName = /__tablename__\s*=\s*['"]([^'"]+)['"]/.exec(block.body)?.[1];
		if (!tableName) {
			continue;
		}
		const lines = block.body.split('\n');
		lines.forEach((line, offset) => {
			const field = /^\s+(\w+)\s*(?::\s*Mapped\[([^\]]+)\])?\s*=\s*(?:mapped_column|Column)\s*\((.*)\)\s*$/.exec(line);
			if (!field) {
				return;
			}
			const args = splitTopLevel(field[3]);
			const typeArg = args.find(arg => /^[A-Z]\w*(?:\(.*\))?$/.test(arg) && !/^ForeignKey/.test(arg)) ?? field[2] ?? '';
			const foreign = /ForeignKey\s*\(\s*['"]([\w.]+)\.(\w+)['"]/.exec(field[3]);
			const primaryKey = /primary_key\s*=\s*True/.test(field[3]);
			out.push(column(tableName, field[1], {
				type: typeArg.replace(/\s+/g, ' '),
				nullable: sqlalchemyNullable(field[2], field[3], primaryKey),
				primaryKey,
				refTable: foreign?.[1] ?? '',
				refColumn: foreign?.[2] ?? '',
			}, block.startLine + offset + 1));
		});
	}
	return out;
}

function sqlalchemyNullable(mapped: string | undefined, args: string, primaryKey: boolean): boolean {
	if (/nullable\s*=\s*True/.test(args)) {
		return true;
	}
	if (primaryKey || /nullable\s*=\s*False/.test(args)) {
		return false;
	}
	return mapped ? /Optional|\| None/.test(mapped) : true;
}

// Django ---------------------------------------------------------------------------------------------------------

function djangoColumns(content: string): ExtractedColumn[] {
	if (!/django\.db|models\.Model/.test(content)) {
		return [];
	}
	const out: ExtractedColumn[] = [];
	for (const block of classBlocks(content)) {
		if (!/models\.Model|Model\b/.test(block.bases)) {
			continue;
		}
		block.body.split('\n').forEach((line, offset) => {
			const field = /^\s+(\w+)\s*=\s*models\.(\w+)\s*\((.*)\)\s*$/.exec(line);
			if (!field) {
				return;
			}
			const isRelation = /^(ForeignKey|OneToOneField)$/.test(field[2]);
			const target = isRelation ? /^\s*['"]?([\w.]+)['"]?/.exec(field[3])?.[1]?.split('.').pop() ?? '' : '';
			out.push(column(block.name, isRelation ? `${field[1]}_id` : field[1], {
				type: field[2],
				nullable: /null\s*=\s*True/.test(field[3]),
				primaryKey: /primary_key\s*=\s*True/.test(field[3]) || field[2] === 'AutoField',
				refTable: target,
				refColumn: target ? 'id' : '',
			}, block.startLine + offset + 1));
		});
	}
	return out;
}

// Alembic --------------------------------------------------------------------------------------------------------

function alembicColumns(content: string): ExtractedColumn[] {
	if (!/\bop\.(?:create_table|add_column)\b/.test(content)) {
		return [];
	}
	const out: ExtractedColumn[] = [];
	const sqlaColumn = (table: string, source: string, startLine: number): ExtractedColumn | undefined => {
		const args = splitTopLevel(source);
		const name = /^['"]([^'"]+)['"]$/.exec(args[0] ?? '')?.[1];
		if (!name) {
			return undefined;
		}
		const type = (args[1] ?? '').replace(/^sa\.|^sqlalchemy\./, '');
		const foreign = /ForeignKey\s*\(\s*['"]([\w.]+)\.(\w+)['"]/.exec(source);
		const primaryKey = /primary_key\s*=\s*True/.test(source);
		return column(table, name, {
			type,
			nullable: !/nullable\s*=\s*False/.test(source) && !primaryKey,
			primaryKey,
			refTable: foreign?.[1] ?? '',
			refColumn: foreign?.[2] ?? '',
		}, startLine);
	};
	for (const match of content.matchAll(/op\.create_table\s*\(\s*['"]([^'"]+)['"]\s*,/g)) {
		const open = content.indexOf('(', match.index ?? 0);
		const close = matchingBracket(content, open);
		if (close < 0) {
			continue;
		}
		const table = match[1];
		const columns = new Map<string, ExtractedColumn>();
		for (const arg of splitTopLevel(content.slice(open + 1, close)).slice(1)) {
			const columnCall = /^(?:sa|sqlalchemy)\.Column\s*\(([\s\S]*)\)$/.exec(arg);
			if (columnCall) {
				const found = sqlaColumn(table, columnCall[1], lineOf(content, (match.index ?? 0)));
				if (found) {
					columns.set(found.column, found);
				}
				continue;
			}
			const foreign = /ForeignKeyConstraint\s*\(\s*\[([^\]]*)\]\s*,\s*\[([^\]]*)\]/.exec(arg);
			if (foreign) {
				const locals = [...foreign[1].matchAll(/['"]([^'"]+)['"]/g)].map(item => item[1]);
				const remotes = [...foreign[2].matchAll(/['"]([\w.]+)\.(\w+)['"]/g)];
				locals.forEach((local, index) => {
					const found = columns.get(local);
					if (found && remotes[index]) {
						found.refTable = remotes[index][1];
						found.refColumn = remotes[index][2];
					}
				});
				continue;
			}
			const primary = /PrimaryKeyConstraint\s*\(([^)]*)\)/.exec(arg);
			for (const key of primary?.[1].matchAll(/['"]([^'"]+)['"]/g) ?? []) {
				const found = columns.get(key[1]);
				if (found) {
					found.primaryKey = true;
					found.nullable = false;
				}
			}
		}
		out.push(...columns.values());
	}
	for (const match of content.matchAll(/op\.add_column\s*\(\s*['"]([^'"]+)['"]\s*,\s*(?:sa|sqlalchemy)\.Column\s*\(/g)) {
		const open = content.indexOf('(', (match.index ?? 0) + match[0].length - 1);
		const close = matchingBracket(content, open);
		const found = close > 0 ? sqlaColumn(match[1], content.slice(open + 1, close), lineOf(content, match.index ?? 0)) : undefined;
		if (found) {
			out.push(found);
		}
	}
	return out;
}
