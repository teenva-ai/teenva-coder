/**
 * Dominant patterns and conventions of a repository, read from data the code index already holds (file paths,
 * class-like symbols, a few method names and the external import specifiers). No file is opened, no model is asked.
 *
 * The rule is "no false confidence": a pattern is reported only with at least `MIN_*` independent files of evidence,
 * and the report is at most `MAX_PATTERN_LINES` short lines, each carrying its evidence counts.
 */

import { isClassKind, isJudgeablePath, isTypeKind, fileStem, normalizePathText, type IndexReader } from './analysis-paths.ts';
import { parseHeritage } from './expand.ts';

export const MAX_PATTERN_LINES = 3;
/** Named-file evidence: repository, factory, adapter and controller files needed before the pattern is reported. */
export const MIN_NAMED_FILES = 3;
/** A service layer is a common name, so it needs a little more evidence. */
export const MIN_SERVICE_FILES = 4;
export const MIN_DI_FILES = 2;
export const MIN_ORM_FILES = 2;
export const MIN_EVENT_FILES = 3;
export const MIN_SINGLETON_CLASSES = 3;
/** An interface or base type is "strategy-like" with this many implementations in at least two files. */
export const MIN_IMPLEMENTATIONS = 3;
export const MIN_LAYOUT_FOLDER_FILES = 2;
export const MIN_HOOKS = 3;
export const MIN_COMPONENT_FILES = 5;
export const MIN_TEST_FILES = 3;
/** Fraction of files a naming or test-layout convention must cover to be called "dominant". */
export const DOMINANT_SHARE = 0.75;
export const MIN_FILES_FOR_NAMING = 10;
const MAX_PATTERN_ITEMS = 4;

export interface PatternFacts {
	files: Array<{ path: string; language?: string }>;
	/** Class-like declarations (class, interface, struct, trait). */
	types?: Array<{ path: string; name: string; kind: string; signature: string }>;
	/** Methods with a name that matters to a pattern (`getInstance`, `emit`, `subscribe`...). */
	methods?: Array<{ path: string; parent: string; name: string }>;
	/** Top-level functions named `useXxx`. */
	hooks?: Array<{ path: string; name: string }>;
	/** External (non-relative) import specifiers, one row per file and specifier. */
	imports?: Array<{ path: string; imported: string }>;
}

export interface PatternFinding {
	id: string;
	label: string;
	/** Distinct files that carry the evidence. */
	files: number;
	/** What the evidence is, for the tool output: `UserRepository, OrderRepository, ...`. */
	examples: string[];
	detail?: string;
}

export interface PatternReport {
	patterns: PatternFinding[];
	layout: string[];
	conventions: string[];
	lines: string[];
}

const DI_FRAMEWORKS: Array<{ name: string; pattern: RegExp }> = [
	{ name: 'NestJS', pattern: /^@nestjs\/(?:common|core)(?:\/|$)/ },
	{ name: 'InversifyJS', pattern: /^inversify(?:\/|$)/ },
	{ name: 'tsyringe', pattern: /^tsyringe(?:\/|$)/ },
	{ name: 'TypeDI', pattern: /^typedi(?:\/|$)/ },
	{ name: 'Angular', pattern: /^@angular\/core(?:\/|$)/ },
	{ name: 'Spring', pattern: /^org\.springframework\.(?:beans|context|stereotype)\b/ },
	{ name: 'Jakarta/javax inject', pattern: /^(?:javax|jakarta)\.inject\b/ },
	{ name: 'Guice', pattern: /^com\.google\.inject\b/ },
	{ name: 'Dagger/Hilt', pattern: /^(?:dagger|dagger\.hilt)\b/ },
	{ name: '.NET DI', pattern: /^Microsoft\.Extensions\.DependencyInjection\b/ },
	{ name: 'dependency-injector', pattern: /^dependency_injector\b/ },
	{ name: 'Koin', pattern: /^org\.koin\b/ },
];

const ORM_FRAMEWORKS: Array<{ name: string; pattern: RegExp }> = [
	{ name: 'TypeORM', pattern: /^typeorm(?:\/|$)/ },
	{ name: 'Sequelize', pattern: /^sequelize(?:-typescript)?(?:\/|$)/ },
	{ name: 'Mongoose', pattern: /^mongoose(?:\/|$)/ },
	{ name: 'Prisma', pattern: /^@prisma\/client(?:\/|$)/ },
	{ name: 'Drizzle', pattern: /^drizzle-orm(?:\/|$)/ },
	{ name: 'MikroORM', pattern: /^@mikro-orm\// },
	{ name: 'SQLAlchemy', pattern: /^sqlalchemy\b/ },
	{ name: 'Django ORM', pattern: /^django\.db\b/ },
	{ name: 'SQLModel', pattern: /^sqlmodel\b/ },
	{ name: 'Peewee', pattern: /^peewee\b/ },
	{ name: 'GORM', pattern: /^gorm\.io\// },
	{ name: 'JPA/Hibernate', pattern: /^(?:javax|jakarta)\.persistence\b|^org\.hibernate\b/ },
	{ name: 'Entity Framework', pattern: /^Microsoft\.EntityFrameworkCore\b/ },
	{ name: 'Diesel', pattern: /^diesel\b/ },
];

const EVENT_LIBRARIES = /^(?:node:)?events$|^eventemitter[23]?$|^mitt$|^tiny-emitter$|^rxjs(?:\/|$)|^blinker\b|^pyee\b|^django\.dispatch\b/;

const PATTERN_METHOD_NAMES = ['getInstance', 'get_instance', 'sharedInstance', 'emit', 'publish', 'dispatch', 'notify', 'on', 'subscribe', 'addListener', 'addEventListener', 'attach'];
const EMIT_NAMES = new Set(['emit', 'publish', 'dispatch', 'notify']);
const LISTEN_NAMES = new Set(['on', 'subscribe', 'addListener', 'addEventListener', 'attach']);
const SINGLETON_NAMES = new Set(['getInstance', 'get_instance', 'sharedInstance']);

/** Bases every language has; a class "extending" them says nothing about the design. */
const IGNORED_BASES = new Set([
	'Error', 'Exception', 'Object', 'Component', 'PureComponent', 'Enum', 'BaseModel', 'Model', 'TestCase', 'ABC', 'Protocol', 'Struct',
	'Disposable', 'Thread', 'Runnable', 'Serializable', 'Comparable', 'Base', 'Mixin', 'NamedTuple', 'TypedDict', 'Generic', 'Record',
]);

function sourceFiles(facts: PatternFacts): Array<{ path: string; language: string }> {
	return facts.files
		.map(file => ({ path: normalizePathText(file.path), language: file.language ?? '' }))
		.filter(file => isJudgeablePath(file.path, file.language));
}

function exampleList(values: Iterable<string>, max = 3): string[] {
	return [...new Set(values)].sort().slice(0, max);
}

function splitWords(name: string): string[] {
	return name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_.\-]+/g, ' ').toLowerCase().split(' ').filter(Boolean);
}

/** Does a file stem such as `user.repository`, `user_repository` or `UserRepository` end in the given word? */
function stemEndsWith(stem: string, words: readonly string[]): boolean {
	const parts = splitWords(stem);
	return parts.length >= 2 && words.includes(parts[parts.length - 1]);
}

function directorySegments(filePath: string): string[] {
	return filePath.split('/').slice(0, -1).map(segment => segment.toLowerCase());
}

interface NamedRule {
	id: string;
	label: string;
	min: number;
	typeName: RegExp;
	typeKinds: 'class' | 'type';
	stemWords: readonly string[];
	dirs: readonly string[];
}

const NAMED_RULES: NamedRule[] = [
	{ id: 'repository', label: 'repository', min: MIN_NAMED_FILES, typeName: /^[A-Z]\w*Repositor(?:y|ies)$|^[A-Z]\w*Repo$|^I[A-Z]\w*Repository$/, typeKinds: 'type', stemWords: ['repository', 'repositories', 'repo'], dirs: ['repositories', 'repository'] },
	{ id: 'service', label: 'service layer', min: MIN_SERVICE_FILES, typeName: /^[A-Z]\w*Service$/, typeKinds: 'class', stemWords: ['service'], dirs: ['services'] },
	{ id: 'controller', label: 'controller/handler', min: MIN_NAMED_FILES, typeName: /^[A-Z]\w*(?:Controller|Handler)$/, typeKinds: 'class', stemWords: ['controller', 'handler', 'handlers'], dirs: ['controllers', 'handlers'] },
	{ id: 'factory', label: 'factory', min: MIN_NAMED_FILES, typeName: /^[A-Z]\w*Factory$/, typeKinds: 'type', stemWords: ['factory'], dirs: ['factories'] },
	{ id: 'adapter', label: 'adapter', min: MIN_NAMED_FILES, typeName: /^[A-Z]\w*Adapter$/, typeKinds: 'type', stemWords: ['adapter'], dirs: ['adapters'] },
];

function namedFinding(rule: NamedRule, files: Set<string>, facts: PatternFacts, judged: Set<string>): PatternFinding | undefined {
	const evidence = new Set<string>();
	const examples: string[] = [];
	for (const type of facts.types ?? []) {
		if (!judged.has(type.path) || !rule.typeName.test(type.name)) {
			continue;
		}
		if (rule.typeKinds === 'class' ? !isClassKind(type.kind) : !isTypeKind(type.kind)) {
			continue;
		}
		evidence.add(type.path);
		examples.push(type.name);
	}
	for (const filePath of files) {
		if (stemEndsWith(fileStem(filePath), rule.stemWords) || directorySegments(filePath).some(segment => rule.dirs.includes(segment))) {
			evidence.add(filePath);
			if (examples.length < 3) {
				examples.push(fileStem(filePath));
			}
		}
	}
	if (evidence.size < rule.min) {
		return undefined;
	}
	return { id: rule.id, label: rule.label, files: evidence.size, examples: exampleList(examples) };
}

function frameworkImports(facts: PatternFacts, judged: Set<string>, frameworks: ReadonlyArray<{ name: string; pattern: RegExp }>): { files: Set<string>; names: Map<string, Set<string>> } {
	const files = new Set<string>();
	const names = new Map<string, Set<string>>();
	for (const item of facts.imports ?? []) {
		if (!judged.has(item.path)) {
			continue;
		}
		for (const framework of frameworks) {
			if (framework.pattern.test(item.imported)) {
				files.add(item.path);
				const set = names.get(framework.name) ?? new Set<string>();
				set.add(item.path);
				names.set(framework.name, set);
			}
		}
	}
	return { files, names };
}

function topFramework(names: Map<string, Set<string>>): string {
	return [...names.entries()].sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0])).slice(0, 2).map(([name]) => name).join(' + ');
}

function strategyFinding(facts: PatternFacts, judged: Set<string>): PatternFinding | undefined {
	const types = (facts.types ?? []).filter(type => judged.has(type.path));
	const definitions = new Map<string, number>();
	for (const type of types) {
		definitions.set(type.name, (definitions.get(type.name) ?? 0) + 1);
	}
	const implementations = new Map<string, Array<{ name: string; path: string }>>();
	for (const type of types) {
		if (!isClassKind(type.kind)) {
			continue;
		}
		const heritage = parseHeritage(type.signature, type.name);
		for (const base of [...heritage.extends, ...heritage.implements]) {
			if (IGNORED_BASES.has(base) || !definitions.has(base) || base === type.name) {
				continue;
			}
			const list = implementations.get(base) ?? [];
			list.push({ name: type.name, path: type.path });
			implementations.set(base, list);
		}
	}
	const strong = [...implementations.entries()]
		.filter(([, list]) => list.length >= MIN_IMPLEMENTATIONS && new Set(list.map(item => item.path)).size >= 2)
		.sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
	if (strong.length === 0) {
		return undefined;
	}
	const files = new Set<string>();
	for (const [, list] of strong) {
		for (const item of list) {
			files.add(item.path);
		}
	}
	return {
		id: 'strategy',
		label: 'base types with several implementations',
		files: files.size,
		examples: strong.slice(0, 2).map(([base, list]) => `${base} x${list.length}`),
		detail: strong.slice(0, 2).map(([base, list]) => `${base} (${list.length} impls)`).join(', '),
	};
}

function observerFinding(facts: PatternFacts, judged: Set<string>): PatternFinding | undefined {
	const files = new Set<string>();
	for (const item of facts.imports ?? []) {
		if (judged.has(item.path) && EVENT_LIBRARIES.test(item.imported)) {
			files.add(item.path);
		}
	}
	const byClass = new Map<string, { path: string; emit: boolean; listen: boolean }>();
	for (const method of facts.methods ?? []) {
		if (!judged.has(method.path) || !method.parent) {
			continue;
		}
		const key = `${method.path}::${method.parent}`;
		const entry = byClass.get(key) ?? { path: method.path, emit: false, listen: false };
		entry.emit = entry.emit || EMIT_NAMES.has(method.name);
		entry.listen = entry.listen || LISTEN_NAMES.has(method.name);
		byClass.set(key, entry);
	}
	const observers = [...byClass.entries()].filter(([, entry]) => entry.emit && entry.listen);
	for (const [, entry] of observers) {
		files.add(entry.path);
	}
	if (files.size < MIN_EVENT_FILES) {
		return undefined;
	}
	return { id: 'observer', label: 'observer/event emitter', files: files.size, examples: observers.slice(0, 2).map(([key]) => key.split('::')[1]) };
}

function singletonFinding(facts: PatternFacts, judged: Set<string>): PatternFinding | undefined {
	const classes = new Map<string, string>();
	for (const method of facts.methods ?? []) {
		if (judged.has(method.path) && method.parent && SINGLETON_NAMES.has(method.name)) {
			classes.set(`${method.path}::${method.parent}`, method.parent);
		}
	}
	if (classes.size < MIN_SINGLETON_CLASSES) {
		return undefined;
	}
	return { id: 'singleton', label: 'singleton accessors', files: new Set([...classes.keys()].map(key => key.split('::')[0])).size, examples: exampleList(classes.values()) };
}

function uiFinding(facts: PatternFacts, files: Array<{ path: string; language: string }>): PatternFinding | undefined {
	const components = files.filter(file => /\.(?:tsx|jsx|vue|svelte)$/.test(file.path));
	const hooks = new Set((facts.hooks ?? []).filter(hook => isJudgeablePath(hook.path)).map(hook => hook.name));
	const hasComponents = components.length >= MIN_COMPONENT_FILES;
	const hasHooks = hooks.size >= MIN_HOOKS;
	if (!hasComponents && !hasHooks) {
		return undefined;
	}
	const parts = [hasComponents ? `${components.length} component files` : '', hasHooks ? `${hooks.size} hooks` : ''].filter(Boolean);
	return { id: 'ui', label: 'UI components/hooks', files: components.length || hooks.size, examples: exampleList(hooks), detail: parts.join(', ') };
}

function layoutLines(files: Array<{ path: string }>): string[] {
	const counts = new Map<string, number>();
	for (const file of files) {
		for (const segment of new Set(directorySegments(file.path))) {
			counts.set(segment, (counts.get(segment) ?? 0) + 1);
		}
	}
	const has = (...names: string[]): string | undefined => names.find(name => (counts.get(name) ?? 0) >= MIN_LAYOUT_FOLDER_FILES);
	const lines: string[] = [];
	const model = has('models', 'model');
	const view = has('views', 'view', 'templates');
	const controller = has('controllers', 'controller');
	const viewModel = has('viewmodels', 'view-models', 'viewmodel', 'view_models');
	if (model && view && controller) {
		lines.push(`MVC folders (${model}/ ${counts.get(model)}, ${view}/ ${counts.get(view)}, ${controller}/ ${counts.get(controller)} files)`);
	} else if (viewModel && view) {
		lines.push(`MVVM folders (${viewModel}/ ${counts.get(viewModel)}, ${view}/ ${counts.get(view)} files)`);
	}
	const domain = has('domain', 'domains', 'entities');
	const infra = has('adapters', 'infrastructure', 'infra');
	const application = has('application', 'usecases', 'use-cases', 'use_cases', 'ports');
	if (domain && infra && application) {
		lines.push(`hexagonal/clean layers (${domain}/ ${counts.get(domain)}, ${application}/ ${counts.get(application)}, ${infra}/ ${counts.get(infra)} files)`);
	}
	return lines;
}

type CaseStyle = 'kebab-case' | 'snake_case' | 'camelCase' | 'PascalCase';

function caseStyleOf(stem: string): CaseStyle | undefined {
	const word = stem.replace(/\.(?:test|spec|d|config|module|service|controller|component|stories)$/i, '').split('.')[0];
	if (/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(word)) {
		return 'kebab-case';
	}
	if (/^[a-z0-9]+(?:_[a-z0-9]+)+$/.test(word)) {
		return 'snake_case';
	}
	if (/^[a-z][a-z0-9]*[A-Z][A-Za-z0-9]*$/.test(word)) {
		return 'camelCase';
	}
	if (/^[A-Z][a-z0-9]+(?:[A-Z][A-Za-z0-9]*)+$/.test(word)) {
		return 'PascalCase';
	}
	return undefined;
}

function conventionLines(all: PatternFacts['files'], files: Array<{ path: string }>): string[] {
	const lines: string[] = [];
	const tests = all.map(file => normalizePathText(file.path)).filter(filePath => /\.(?:test|spec)\.[a-z]+$|(?:^|\/)test_[^/]+\.py$|_test\.(?:go|py)$/.test(filePath) && !/\.d\.ts$/.test(filePath));
	if (tests.length >= MIN_TEST_FILES) {
		const separate = tests.filter(filePath => /(?:^|\/)(?:tests?|__tests__|spec|specs)\//.test(filePath)).length;
		const style = /\.spec\./.test(tests[0]) && tests.filter(filePath => /\.spec\./.test(filePath)).length > tests.length / 2 ? '*.spec' : tests.filter(filePath => /\.test\./.test(filePath)).length > tests.length / 2 ? '*.test' : 'test files';
		if (separate / tests.length >= DOMINANT_SHARE) {
			const dir = /(?:^|\/)(tests?|__tests__|spec|specs)\//.exec(tests.find(filePath => /(?:^|\/)(?:tests?|__tests__|spec|specs)\//.test(filePath)) ?? '')?.[1] ?? 'test';
			lines.push(`${tests.length} ${style} files in ${dir}/ folders`);
		} else if (separate / tests.length <= 1 - DOMINANT_SHARE) {
			lines.push(`${tests.length} ${style} files next to the code`);
		}
	}
	const tally = new Map<CaseStyle, number>();
	let named = 0;
	for (const file of files) {
		if (/\.(?:md|json|ya?ml|toml|txt|lock|svg|png)$/i.test(file.path)) {
			continue;
		}
		const style = caseStyleOf(fileStem(file.path));
		if (style) {
			tally.set(style, (tally.get(style) ?? 0) + 1);
			named++;
		}
	}
	if (named >= MIN_FILES_FOR_NAMING) {
		const [style, count] = [...tally.entries()].sort((a, b) => b[1] - a[1])[0];
		if (count / named >= DOMINANT_SHARE) {
			lines.push(`${style} file names (${count} of ${named})`);
		}
	}
	return lines;
}

/** Detect patterns and conventions in already-collected facts. Pure; no I/O. */
export function detectPatterns(facts: PatternFacts): PatternReport {
	const files = sourceFiles(facts);
	const judged = new Set(files.map(file => file.path));
	const filePaths = new Set(files.map(file => file.path));
	const findings: PatternFinding[] = [];
	for (const rule of NAMED_RULES) {
		const found = namedFinding(rule, filePaths, facts, judged);
		if (found) {
			findings.push(found);
		}
	}
	const di = frameworkImports(facts, judged, DI_FRAMEWORKS);
	if (di.files.size >= MIN_DI_FILES) {
		findings.push({ id: 'di', label: 'dependency injection', files: di.files.size, examples: [], detail: topFramework(di.names) });
	}
	const orm = frameworkImports(facts, judged, ORM_FRAMEWORKS);
	if (orm.files.size >= MIN_ORM_FILES) {
		findings.push({ id: 'orm', label: 'ORM models', files: orm.files.size, examples: [], detail: topFramework(orm.names) });
	}
	for (const extra of [strategyFinding(facts, judged), observerFinding(facts, judged), singletonFinding(facts, judged), uiFinding(facts, files)]) {
		if (extra) {
			findings.push(extra);
		}
	}
	findings.sort((a, b) => b.files - a.files || a.id.localeCompare(b.id));
	const top = findings.slice(0, MAX_PATTERN_ITEMS);
	const layout = layoutLines(files);
	const conventions = conventionLines(facts.files, files);
	const lines: string[] = [];
	if (top.length > 0) {
		lines.push(`Patterns: ${top.map((finding, index) => formatFinding(finding, index === 0)).join(', ')}`);
	}
	if (layout.length > 0) {
		lines.push(`Layout: ${layout.join('; ')}`);
	}
	if (conventions.length > 0) {
		lines.push(`Conventions: ${conventions.join('; ')}`);
	}
	return { patterns: top, layout, conventions, lines: lines.slice(0, MAX_PATTERN_LINES) };
}

function formatFinding(finding: PatternFinding, first: boolean): string {
	const count = `${finding.files}${first ? ' files' : ''}`;
	if (finding.id === 'di' || finding.id === 'orm') {
		return `${finding.label} (${finding.detail ?? ''}${finding.detail ? ', ' : ''}${count})`;
	}
	if (finding.id === 'strategy') {
		return `${finding.label}: ${finding.detail ?? ''}`;
	}
	if (finding.id === 'ui') {
		return `${finding.label} (${finding.detail ?? count})`;
	}
	return `${finding.label} (${count})`;
}

/** The index rows the detectors need, in a handful of queries. Typical cost is a few milliseconds per 10k files. */
export function collectPatternFacts(reader: IndexReader): PatternFacts {
	const files = reader.rows<{ path: string; language: string }>('SELECT path, language FROM files');
	const types = reader.rows<{ path: string; name: string; kind: string; signature: string }>(
		`SELECT path, name, kind, signature FROM symbols
		 WHERE kind LIKE '%class%' OR kind LIKE '%interface%' OR kind LIKE '%struct%' OR kind LIKE '%trait%' OR kind = 'protocol' OR kind = 'actor' OR kind = 'object'
		 LIMIT 30000`,
	);
	const names = PATTERN_METHOD_NAMES.map(() => '?').join(', ');
	const methods = reader.rows<{ path: string; parent: string; name: string }>(
		`SELECT path, parent, name FROM symbols WHERE parent <> '' AND name IN (${names}) LIMIT 20000`,
		...PATTERN_METHOD_NAMES,
	);
	const hooks = reader.rows<{ path: string; name: string }>(
		`SELECT path, name FROM symbols WHERE parent = '' AND name GLOB 'use[A-Z]*' AND (path LIKE '%.ts' OR path LIKE '%.tsx' OR path LIKE '%.js' OR path LIKE '%.jsx' OR path LIKE '%.vue') LIMIT 5000`,
	);
	const imports = reader.rows<{ path: string; imported: string }>(
		`SELECT DISTINCT path, imported FROM imports WHERE kind <> 'reexport' AND resolved = '' AND imported NOT LIKE '.%' AND imported NOT LIKE '/%' LIMIT 80000`,
	);
	return { files, types, methods, hooks, imports };
}

/** The lines for the repository map. Never throws: a failed detection simply adds nothing. */
export function patternLinesFromIndex(reader: IndexReader): string[] {
	try {
		return detectPatterns(collectPatternFacts(reader)).lines;
	} catch {
		return [];
	}
}

/** The same detection from file paths alone, for a repository map built before an index exists. */
export function patternLinesFromPaths(filePaths: readonly string[]): string[] {
	return detectPatterns({ files: filePaths.map(filePath => ({ path: filePath })) }).lines;
}
