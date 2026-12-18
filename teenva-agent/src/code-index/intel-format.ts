/** Text renderings of the intelligence queries, for the agent tools. Every renderer caps its output. */

import { pickArchitectureSummary } from './architecture-summary.ts';
import type { ArchitectureInfo, DefinitionHit, EndpointInfo, OutlineSymbol, ReferenceHit, TableInfo } from './intel-queries.ts';
import type { DbStructure } from './db-introspect.ts';
import type { DocsSyncReport } from './docs-sync.ts';
import type { QualityReport } from './quality.ts';
import type { LocalRefactorSignals } from './refactor-signals.ts';
import type { SqliteTable } from './sqlite-introspect.ts';

const OUTPUT_CAP = 8_000;

export function capOutput(text: string, cap = OUTPUT_CAP): string {
	return text.length <= cap ? text : `${text.slice(0, cap)}\n…[output truncated at ${cap} characters; narrow the request]`;
}

export function formatOutline(filePath: string, symbols: readonly OutlineSymbol[]): string {
	if (symbols.length === 0) {
		return `No symbols are indexed for ${filePath}. The file may be new, excluded, or not source code; try read_file.`;
	}
	const lines = [`Outline of ${filePath} (${symbols.length} symbols):`];
	for (const symbol of symbols) {
		const indent = symbol.parent ? '  ' : '';
		const flags = symbol.exported ? ' [exported]' : '';
		const signature = symbol.signature && symbol.signature !== symbol.name ? `  ${symbol.signature}` : '';
		const range = symbol.endLine > symbol.startLine ? `${symbol.startLine}-${symbol.endLine}` : `${symbol.startLine}`;
		lines.push(`${indent}${range}: ${symbol.kind} ${symbol.name}${flags}${signature}`);
		if (symbol.doc) {
			lines.push(`${indent}    ${symbol.doc.replace(/\s+/g, ' ').slice(0, 160)}`);
		}
	}
	return capOutput(lines.join('\n'));
}

export function formatDefinitions(name: string, hits: readonly DefinitionHit[]): string {
	if (hits.length === 0) {
		return `No definition of "${name}" in the index. It may be a library symbol, or the file is not indexed yet.`;
	}
	const lines = [`Definitions of "${name}" (best first):`];
	for (const hit of hits) {
		const where = hit.parent ? `${hit.parent}.${hit.name}` : hit.name;
		lines.push(`${hit.path}:${hit.startLine}: ${hit.kind} ${where}${hit.exported ? ' [exported]' : ''}${hit.signature ? `  ${hit.signature}` : ''}`);
	}
	return capOutput(lines.join('\n'));
}

export function formatReferences(name: string, result: { references: readonly ReferenceHit[]; definitionFiles: readonly string[] }): string {
	if (result.references.length === 0) {
		return `No references to "${name}" in the index.${result.definitionFiles.length > 0 ? ` Defined in ${result.definitionFiles.slice(0, 3).join(', ')}.` : ''}`;
	}
	const lines = [`References to "${name}" (${result.definitionFiles.length > 0 ? `defined in ${result.definitionFiles.slice(0, 3).join(', ')}` : 'no definition indexed'}); [scoped] = the file is, or imports, a defining file:`];
	for (const hit of result.references) {
		lines.push(`${hit.path}:${hit.startLine}${hit.inScope ? ' [scoped]' : ''}`);
	}
	return capOutput(lines.join('\n'));
}

export function formatReach(title: string, reached: ReadonlyArray<{ path: string; distance: number }>, truncated: boolean): string {
	if (reached.length === 0) {
		return `${title}: none in the index.`;
	}
	const lines = [`${title} (${reached.length}${truncated ? '+' : ''} files; distance = import hops):`];
	for (const item of reached) {
		lines.push(`${'  '.repeat(Math.min(item.distance - 1, 4))}${item.path}  (${item.distance})`);
	}
	return capOutput(lines.join('\n'));
}

export function formatCallers(name: string, callers: ReadonlyArray<{ path: string; caller: string; callerKind: string; callerLine: number; lines: number[] }>): string {
	if (callers.length === 0) {
		return `No callers of "${name}" in the index.`;
	}
	const lines = [`"${name}" is used by:`];
	for (const item of callers) {
		lines.push(`${item.path}:${item.callerLine}: ${item.callerKind ? `${item.callerKind} ` : ''}${item.caller}  (lines ${item.lines.slice(0, 6).join(', ')}${item.lines.length > 6 ? ', …' : ''})`);
	}
	return capOutput(lines.join('\n'));
}

export function formatCallees(name: string, callees: ReadonlyArray<{ name: string; path: string; kind: string; startLine: number }>): string {
	if (callees.length === 0) {
		return `"${name}" uses no indexed symbols, or it is not indexed in that file.`;
	}
	const lines = [`"${name}" uses:`];
	for (const item of callees) {
		lines.push(`${item.path}:${item.startLine}: ${item.kind} ${item.name}`);
	}
	return capOutput(lines.join('\n'));
}

export function formatArchitecture(info: ArchitectureInfo): string {
	const lines = [`Architecture from the import graph (${info.fileCount} files):`];
	const summary = pickArchitectureSummary(info, info.summary);
	if (summary.text) {
		lines.push(`Summary (${summary.source === 'server' ? 'written by the Teenva model' : 'derived from the import graph'}): ${summary.text}`);
	}
	lines.push('Modules:');
	const outgoing = new Map<string, string[]>();
	for (const edge of info.moduleEdges) {
		outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), `${edge.to} (${edge.count})`]);
	}
	for (const module of info.modules.slice(0, 25)) {
		const deps = (outgoing.get(module.name) ?? []).slice(0, 6);
		lines.push(`- ${module.name}: ${module.fileCount} files${deps.length > 0 ? `; imports ${deps.join(', ')}` : ''}`);
	}
	if (info.layers && info.layers.length > 0) {
		lines.push(`Layers, top to bottom: ${info.layers.join(' > ')}`);
	}
	if (info.entrypoints.length > 0) {
		lines.push(`Entrypoints: ${info.entrypoints.join(', ')}`);
	}
	for (const line of info.patterns ?? []) {
		lines.push(line);
	}
	if (info.hubs.length > 0) {
		lines.push(`Hub files (most importers): ${info.hubs.map(hub => `${hub.path} (${hub.importers})`).join(', ')}`);
	}
	if (info.cycles.length > 0) {
		lines.push('Circular imports:');
		for (const cycle of info.cycles.slice(0, 5)) {
			lines.push(`- ${cycle.join(' -> ')}`);
		}
	} else {
		lines.push('Circular imports: none found.');
	}
	return capOutput(lines.join('\n'));
}

export function formatEndpoints(endpoints: readonly EndpointInfo[], callers: ReadonlyMap<string, ReadonlyArray<{ path: string; call: string; startLine: number }>> = new Map()): string {
	if (endpoints.length === 0) {
		return 'No matching HTTP endpoints in the index.';
	}
	const lines = [`HTTP endpoints (${endpoints.length}):`];
	for (const endpoint of endpoints) {
		const handler = endpoint.handler ? ` -> ${endpoint.handler}${endpoint.handlerLine ? `:${endpoint.handlerLine}` : ''}` : '';
		const models = [endpoint.requestModel ? `body ${endpoint.requestModel}` : '', endpoint.responseModel ? `returns ${endpoint.responseModel}` : ''].filter(Boolean).join(', ');
		lines.push(`${endpoint.method} ${endpoint.route}  ${endpoint.path}:${endpoint.startLine}${handler}${models ? `  (${models})` : ''}`);
		const used = callers.get(`${endpoint.method} ${endpoint.route}`) ?? [];
		for (const call of used.slice(0, 3)) {
			lines.push(`    called from ${call.path}:${call.startLine}  ${call.call}`);
		}
	}
	return capOutput(lines.join('\n'));
}

export function formatSchema(tables: readonly TableInfo[]): string {
	if (tables.length === 0) {
		return 'No database tables in the index (SQL migrations, Prisma, Drizzle, TypeORM, SQLAlchemy and Django models are read).';
	}
	const lines: string[] = [];
	for (const table of tables) {
		lines.push(`${table.table}  (${table.path})`);
		for (const column of table.columns) {
			const flags = [column.primaryKey ? 'primary key' : '', column.nullable ? '' : 'not null', column.references ? `-> ${column.references.table}.${column.references.column}` : ''].filter(Boolean).join(', ');
			lines.push(`  ${column.name} ${column.type}${flags ? `  [${flags}]` : ''}`);
		}
	}
	return capOutput(lines.join('\n'));
}

export function formatSqlite(dbPath: string, tables: readonly SqliteTable[]): string {
	if (tables.length === 0) {
		return `${dbPath} has no tables.`;
	}
	const lines = [`Live schema of ${dbPath} (read-only; no rows were read):`];
	for (const table of tables) {
		lines.push(`${table.table}`);
		for (const column of table.columns) {
			const flags = [column.primaryKey ? 'primary key' : '', column.nullable ? '' : 'not null', column.references ? `-> ${column.references.table}.${column.references.column}` : ''].filter(Boolean).join(', ');
			lines.push(`  ${column.name} ${column.type}${flags ? `  [${flags}]` : ''}`);
		}
		if (table.indexes.length > 0) {
			lines.push(`  indexes: ${table.indexes.join(', ')}`);
		}
	}
	return capOutput(lines.join('\n'));
}

/** A live Postgres or MySQL structure. `label` names the connection and carries no credentials. */
export function formatDatabase(label: string, structure: DbStructure): string {
	if (structure.total === 0) {
		return `${label} has no tables or views${structure.tables.length === 0 ? ' matching the request' : ''}.`;
	}
	const lines = [`Live schema of ${label}, ${structure.engine} ${structure.version} (read-only; no rows were read):`];
	for (const table of structure.tables) {
		lines.push(`${table.table}${table.kind && table.kind !== 'table' ? `  (${table.kind})` : ''}`);
		for (const column of table.columns) {
			const flags = [column.primaryKey ? 'primary key' : '', column.nullable ? '' : 'not null', column.references ? `-> ${column.references.table}.${column.references.column}` : ''].filter(Boolean).join(', ');
			lines.push(`  ${column.name} ${column.type}${flags ? `  [${flags}]` : ''}`);
		}
		if (table.indexes.length > 0) {
			lines.push(`  indexes: ${table.indexes.join(', ')}`);
		}
	}
	if (structure.truncated) {
		lines.push(`… ${structure.total - structure.tables.length} more tables and views not shown. Pass a table name filter to narrow.`);
	}
	return capOutput(lines.join('\n'));
}

export function formatPackages(packages: ReadonlyArray<{ path: string; name: string; version: string; kind: string; ecosystem: string }>): string {
	if (packages.length === 0) {
		return 'No matching dependencies in the index (package.json, requirements, pyproject, go.mod and Cargo.toml are read).';
	}
	const lines = [`Dependencies (${packages.length}):`];
	for (const item of packages) {
		lines.push(`${item.name} ${item.version || '*'}  [${item.ecosystem}, ${item.kind}]  ${item.path}`);
	}
	return capOutput(lines.join('\n'));
}

export function formatEnvUsage(usage: { defined: ReadonlyArray<{ key: string; definedIn: string[]; usedIn: string[] }>; undefinedKeys: ReadonlyArray<{ key: string; usedIn: string[] }> }, filter = ''): string {
	const needle = filter.trim().toLowerCase();
	const defined = usage.defined.filter(item => !needle || item.key.toLowerCase().includes(needle));
	const undefinedKeys = usage.undefinedKeys.filter(item => !needle || item.key.toLowerCase().includes(needle));
	if (defined.length === 0 && undefinedKeys.length === 0) {
		return 'No matching environment variables in the index. Values are never indexed; only names.';
	}
	const lines = ['Environment variables (names only):'];
	for (const item of defined.slice(0, 80)) {
		lines.push(`${item.key}  defined in ${item.definedIn.join(', ')}; ${item.usedIn.length > 0 ? `read in ${item.usedIn.slice(0, 4).join(', ')}${item.usedIn.length > 4 ? ', …' : ''}` : 'not read in indexed code'}`);
	}
	if (undefinedKeys.length > 0) {
		lines.push('Read in code but not defined in any env file:');
		for (const item of undefinedKeys.slice(0, 60)) {
			lines.push(`${item.key}  read in ${item.usedIn.slice(0, 4).join(', ')}`);
		}
	}
	return capOutput(lines.join('\n'));
}

const METRIC_LABEL: Record<string, string> = {
	'function-length': 'function length',
	parameters: 'parameters',
	complexity: 'cyclomatic complexity (estimate)',
	nesting: 'nesting depth',
	'class-methods': 'methods in class',
	'class-lines': 'class length',
	'file-lines': 'file length',
	'fan-out': 'imports (fan-out)',
	'fan-in': 'importing files (fan-in)',
};

/** Quality findings: file:line, metric, threshold and a one-line suggestion. Says so when nothing is over a threshold. */
export function formatQuality(report: QualityReport, scope: string): string {
	const compared = report.filesCompared > 0;
	const header = `Static quality check of ${scope}: ${report.filesMeasured} file${report.filesMeasured === 1 ? '' : 's'} measured${compared ? `, ${report.filesCompared} compared with an earlier measurement (only what got worse is listed for those)` : ''}.`;
	if (report.findings.length === 0) {
		const skipped = report.skipped.length > 0 ? ` Skipped: ${report.skipped.map(item => `${item.path} (${item.reason})`).join(', ')}.` : '';
		return capOutput(`${header} Nothing is over a threshold${compared ? ' that the edit made worse' : ''}.${skipped}${report.truncatedFiles > 0 ? ` ${report.truncatedFiles} more files were not scanned; pass a narrower path.` : ''}`);
	}
	const lines = [header];
	for (const finding of report.findings) {
		const was = finding.before !== undefined ? `, was ${finding.before}` : finding.introduced ? ', new or was within the limit' : '';
		lines.push(`${finding.path}:${finding.line}  ${finding.symbol}  ${METRIC_LABEL[finding.metric] ?? finding.metric} ${finding.value} (limit ${finding.threshold}${was})  [${finding.severity}]`);
		lines.push(`    -> ${finding.suggestion}`);
	}
	if (report.omitted > 0) {
		lines.push(`… ${report.omitted} more findings not shown. Pass a narrower path.`);
	}
	if (report.truncatedFiles > 0) {
		lines.push(`${report.truncatedFiles} more files were not scanned (newest ${report.filesMeasured + report.skipped.length} first); pass a narrower path.`);
	}
	lines.push('These are estimates from a lexical scan, not a compiler. Fix what is yours; leave older findings alone unless asked.');
	return capOutput(lines.join('\n'));
}

/** Stale docs and undocumented public items. */
export function formatDocsSync(report: DocsSyncReport): string {
	const lines = [`Docs-sync check (${report.docFilesScanned} doc files searched; ${report.basis === 'compared' ? 'compared with an earlier snapshot of the public API' : 'no earlier snapshot'}):`];
	const changes = [
		report.added.length > 0 ? `added: ${report.added.slice(0, 8).join(', ')}` : '',
		report.removed.length > 0 ? `removed: ${report.removed.slice(0, 8).join(', ')}` : '',
		report.renamed.length > 0 ? `renamed: ${report.renamed.slice(0, 6).map(item => `${item.from} -> ${item.to}`).join(', ')}` : '',
	].filter(Boolean);
	if (changes.length > 0) {
		lines.push(`Public API changes: ${changes.join('; ')}.`);
	}
	if (report.stale.length > 0) {
		lines.push('Stale docs (they still describe the old name; update them):');
		for (const item of report.stale) {
			lines.push(`- ${item.kind} ${item.name} was ${item.change === 'renamed' ? `renamed to ${item.newName}` : 'removed'} (${item.source})`);
			for (const doc of item.docs.slice(0, 3)) {
				lines.push(`    ${doc.path}:${doc.line}  ${doc.text.slice(0, 120)}`);
			}
		}
	}
	if (report.undocumented.length > 0) {
		lines.push(report.basis === 'compared' ? 'New public items that no doc mentions (add them where the docs list similar items):' : 'Public items of these files that no doc mentions:');
		for (const item of report.undocumented) {
			lines.push(`- ${item.kind} ${item.name}  ${item.path}:${item.line}${item.status === 'renamed' ? ' (renamed)' : ''}`);
		}
	}
	if (report.stale.length === 0 && report.undocumented.length === 0) {
		lines.push('Nothing to update: no doc mentions a removed or renamed public item, and no new public item lacks docs.');
	}
	for (const note of report.notes) {
		lines.push(`Note: ${note}`);
	}
	return capOutput(lines.join('\n'));
}

/** The local refactor signals, same facts as the backend `/refactor-signals`. */
export function formatRefactorSignals(signals: LocalRefactorSignals): string {
	if (!signals.exists) {
		return 'The code index is empty, so there are no refactor signals yet.';
	}
	const lines = ['Refactor signals from the local index (heuristics: confirm before acting):'];
	if (signals.duplicates.length > 0) {
		lines.push('Identical files (same content hash):');
		for (const group of signals.duplicates) {
			lines.push(`- ${group.paths.join(' == ')}`);
		}
	}
	if (signals.high_fan_in.length > 0) {
		lines.push(`Imported by many files (changes here ripple): ${signals.high_fan_in.map(item => `${item.path} (${item.importers})`).join(', ')}`);
	}
	if (signals.high_fan_out.length > 0) {
		lines.push(`Import many modules (likely doing too much): ${signals.high_fan_out.map(item => `${item.path} (${item.imports})`).join(', ')}`);
	}
	if (signals.dead_exports.length > 0) {
		lines.push('Exports nothing else references (candidates; entry points, tests, barrels and framework files are excluded):');
		for (const item of signals.dead_exports) {
			lines.push(`- ${item.path}${item.line ? `:${item.line}` : ''}  ${item.symbol}`);
		}
	}
	if (signals.large_files.length > 0) {
		lines.push(`Large files (characters): ${signals.large_files.map(item => `${item.path} (${item.size})`).join(', ')}`);
	}
	if (lines.length === 1) {
		lines.push('Nothing stands out: no duplicates, hubs, dead exports or oversized files over the thresholds.');
	}
	return capOutput(lines.join('\n'));
}
