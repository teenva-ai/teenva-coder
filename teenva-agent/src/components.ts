/**
 * UI component intelligence (5.2.F2, 5.6.F1): pure extractors and catalog.
 *
 * - `extractComponents(path, text)` finds React/Solid, Svelte, Vue and Angular components and their props.
 * - `buildComponentCatalog(files)` ranks them by how many files import them and flags shared ones.
 * - `findSimilarComponents(name, props, catalog)` ranks look-alikes of a component about to be created.
 * - `reuseNudge(...)` is the one-line message both the editor guard and the standalone runtime show.
 *
 * No file system, no editor, no network. `TEENVA_COMPONENT_REUSE=0` turns the reuse checks off.
 */

export type ComponentFramework = 'react' | 'svelte' | 'vue' | 'solid' | 'angular';

export interface ExtractedComponent {
	name: string;
	framework: ComponentFramework;
	props: string[];
	line: number;
	exported: boolean;
	kind: 'component';
	/** Angular selector, when there is one. */
	selector?: string;
}

const MAX_TEXT = 300_000;
const MAX_COMPONENTS_PER_FILE = 40;
const MAX_PROPS = 40;
const MAX_SCAN = 24_000;
const BODY_WINDOW = 6_000;

// ---------------------------------------------------------------------------------------------
// Scanning helpers
// ---------------------------------------------------------------------------------------------

const OPEN = '([{<';
const CLOSE = ')]}>';

/** Index just past the string literal that starts at `start`, or `start + 1` when it does not end. */
function skipString(text: string, start: number): number {
	const quote = text[start];
	for (let i = start + 1; i < text.length && i < start + 2_000; i++) {
		if (text[i] === '\\') {
			i++;
			continue;
		}
		if (text[i] === quote) {
			return i + 1;
		}
		if (quote !== '`' && text[i] === '\n') {
			break;
		}
	}
	return start + 1;
}

/** Index just past a comment starting at `start`, or `start` when there is none. */
function skipComment(text: string, start: number): number {
	if (text[start] !== '/') {
		return start;
	}
	if (text[start + 1] === '/') {
		const end = text.indexOf('\n', start);
		return end === -1 ? text.length : end;
	}
	if (text[start + 1] === '*') {
		const end = text.indexOf('*/', start + 2);
		return end === -1 ? text.length : end + 2;
	}
	return start;
}

/** Content between the bracket at `openIndex` and its partner, or undefined. Strings and comments are skipped. */
function balanced(text: string, openIndex: number): { body: string; end: number } | undefined {
	const open = text[openIndex];
	const kind = OPEN.indexOf(open);
	if (kind === -1) {
		return undefined;
	}
	const close = CLOSE[kind];
	let depth = 0;
	const limit = Math.min(text.length, openIndex + MAX_SCAN);
	for (let i = openIndex; i < limit; i++) {
		const ch = text[i];
		if (ch === '"' || ch === '\'' || ch === '`') {
			i = skipString(text, i) - 1;
			continue;
		}
		if (ch === '/') {
			const after = skipComment(text, i);
			if (after !== i) {
				i = after - 1;
				continue;
			}
		}
		if (open === '<' && ch === '=' && text[i + 1] === '>') {
			i++;
			continue;
		}
		if (ch === open) {
			depth++;
		} else if (ch === close) {
			depth--;
			if (depth === 0) {
				return { body: text.slice(openIndex + 1, i), end: i + 1 };
			}
		}
	}
	return undefined;
}

/** Splits at depth 0 on the given separator characters. Comments are dropped, strings are kept whole. */
function splitTop(text: string, separators: string): string[] {
	const parts: string[] = [];
	let current = '';
	let depth = 0;
	for (let i = 0; i < text.length && i < MAX_SCAN; i++) {
		const ch = text[i];
		if (ch === '"' || ch === '\'' || ch === '`') {
			const end = skipString(text, i);
			current += text.slice(i, end);
			i = end - 1;
			continue;
		}
		if (ch === '/') {
			const after = skipComment(text, i);
			if (after !== i) {
				i = after - 1;
				continue;
			}
		}
		if (ch === '=' && text[i + 1] === '>') {
			current += '=>';
			i++;
			continue;
		}
		if (OPEN.includes(ch)) {
			depth++;
		} else if (CLOSE.includes(ch)) {
			depth = Math.max(0, depth - 1);
		}
		if (depth === 0 && separators.includes(ch)) {
			parts.push(current);
			current = '';
			continue;
		}
		current += ch;
	}
	parts.push(current);
	return parts.map(part => part.trim()).filter(part => part.length > 0);
}

/** Property names of a TS type body: `a: string; b?: number; onX(): void`. */
function typeMemberNames(body: string): string[] {
	const names: string[] = [];
	for (const segment of splitTop(body, ',;\n')) {
		const match = /^(?:readonly\s+)?(?:['"]([\w$-]+)['"]|([A-Za-z_$][\w$]*))\s*(?:\?\s*)?[:(]/.exec(segment);
		const name = match?.[1] ?? match?.[2];
		if (name) {
			names.push(name);
		}
	}
	return names;
}

/** Keys of a destructuring pattern or an object literal: `a, b = 1, c: d, ...rest`. */
function patternKeys(body: string, allowShorthand = true): string[] {
	const names: string[] = [];
	for (const segment of splitTop(body, ',')) {
		if (segment.startsWith('...')) {
			continue;
		}
		const match = allowShorthand
			? /^(?:['"]([\w$-]+)['"]|([A-Za-z_$][\w$]*))\s*(?:[:=(?]|$)/.exec(segment)
			: /^(?:['"]([\w$-]+)['"]|([A-Za-z_$][\w$]*))\s*[:(]/.exec(segment);
		const name = match?.[1] ?? match?.[2];
		if (name) {
			names.push(name);
		}
	}
	return names;
}

function unique(items: readonly string[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const item of items) {
		if (!seen.has(item) && item !== 'key' && item !== 'ref') {
			seen.add(item);
			out.push(item);
		}
		if (out.length >= MAX_PROPS) {
			break;
		}
	}
	return out;
}

function lineOf(text: string, index: number): number {
	let line = 1;
	for (let i = 0; i < index && i < text.length; i++) {
		if (text.charCodeAt(i) === 10) {
			line++;
		}
	}
	return line;
}

function baseName(filePath: string): string {
	const normalized = filePath.replace(/\\/g, '/');
	return normalized.slice(normalized.lastIndexOf('/') + 1);
}

function stem(filePath: string): string {
	return baseName(filePath).replace(/\.[^.]*$/, '');
}

function pascal(raw: string): string {
	return raw
		.split(/[^A-Za-z0-9]+/)
		.filter(Boolean)
		.map(word => word[0]!.toUpperCase() + word.slice(1))
		.join('');
}

/** Members of `interface X {}` or `type X = {}` in this file, including a one-level `extends` of local interfaces. */
function localTypeMembers(text: string, typeName: string, depth = 0): string[] {
	const escaped = typeName.replace(/[$]/g, '\\$');
	const declaration = new RegExp(`(?:^|\\n)\\s*(?:export\\s+)?(?:declare\\s+)?(?:interface\\s+${escaped}\\b([^{=]*)|type\\s+${escaped}\\b\\s*(?:<[^=]*>)?\\s*=\\s*)`).exec(text);
	if (!declaration) {
		return [];
	}
	const members: string[] = [];
	const afterHeader = declaration.index + declaration[0].length;
	if (declaration[1] !== undefined) {
		const brace = text.indexOf('{', afterHeader);
		const extended = declaration[1];
		if (depth < 2) {
			for (const parent of /\bextends\s+([\w$.,<>\s]+)/.exec(extended)?.[1]?.split(',') ?? []) {
				const parentName = parent.trim().replace(/<.*$/, '');
				if (/^[A-Za-z_$][\w$]*$/.test(parentName)) {
					members.push(...localTypeMembers(text, parentName, depth + 1));
				}
			}
		}
		const body = brace === -1 ? undefined : balanced(text, brace);
		if (body) {
			members.push(...typeMemberNames(body.body));
		}
		return members;
	}
	// `type X = { ... } & Other` or `type X = Omit<..> & { ... }`: take every top-level object literal of the first statement.
	const statementEnd = Math.min(text.length, afterHeader + 4_000);
	const statement = text.slice(afterHeader, statementEnd);
	let scan = 0;
	let guard = 0;
	while (scan < statement.length && guard++ < 6) {
		const brace = statement.indexOf('{', scan);
		if (brace === -1) {
			break;
		}
		const between = statement.slice(scan, brace);
		if (/;\s*\n\s*(?:export|const|function|type|interface)\b/.test(between)) {
			break;
		}
		const body = balanced(statement, brace);
		if (!body) {
			break;
		}
		members.push(...typeMemberNames(body.body));
		scan = body.end;
	}
	return members;
}

// ---------------------------------------------------------------------------------------------
// React / Solid
// ---------------------------------------------------------------------------------------------

const REACT_DECLARATION =
	/^(export\s+)?(default\s+)?(?:(?:async\s+)?function\s*\*?\s+([A-Z][\w$]*)\s*(?:<[^>(]*>)?\s*\(|(?:const|let|var)\s+([A-Z][\w$]*)\s*(?::\s*[^=\n]+)?=\s*)/gm;
const JSX_RETURN = /(?:return|=>|\(|\?|&&|\|\||:)\s*\(?\s*<(?:[A-Za-z][\w.:-]*|>)/;

const NEXT_TOP_LEVEL = /\n(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|const|let|var|class|type|interface|enum)\b/;

function reactParams(text: string, afterEquals: number): { params: string; paramsEnd: number; wrapper?: string; typeArg?: string } | undefined {
	let i = afterEquals;
	while (/\s/.test(text[i] ?? '')) {
		i++;
	}
	const rest = text.slice(i, i + 120);
	// React.forwardRef<El, Props>( / memo( / observer( ...
	const wrapperMatch = /^((?:React\.)?(?:forwardRef|memo|observer))\s*(?=[<(])/.exec(rest);
	let wrapper: string | undefined;
	let typeArg: string | undefined;
	if (wrapperMatch) {
		wrapper = wrapperMatch[1];
		i += wrapperMatch[0].length;
		if (text[i] === '<') {
			const generics = balanced(text, i);
			if (!generics) {
				return undefined;
			}
			const args = splitTop(generics.body, ',');
			typeArg = wrapperMatch[1].endsWith('forwardRef') ? args[1] : args[0];
			i = generics.end;
		}
		while (/\s/.test(text[i] ?? '')) {
			i++;
		}
		if (text[i] !== '(') {
			return undefined;
		}
		i++;
		while (/\s/.test(text[i] ?? '')) {
			i++;
		}
		// memo(forwardRef(...)) nests one more wrapper; unwrap one level.
		const inner = /^((?:React\.)?(?:forwardRef|memo))\s*(?=[<(])/.exec(text.slice(i, i + 60));
		if (inner) {
			return reactParams(text, i);
		}
		if (/^(?:async\s+)?function\b/.test(text.slice(i, i + 20))) {
			const paren = text.indexOf('(', i);
			if (paren === -1) {
				return undefined;
			}
			i = paren;
		}
	} else if (/^(?:async\s+)?function\b/.test(rest)) {
		const paren = text.indexOf('(', i);
		if (paren === -1) {
			return undefined;
		}
		i = paren;
	}
	// Optional generic arrow params `<T,>(`.
	if (text[i] === '<') {
		const generics = balanced(text, i);
		if (!generics) {
			return undefined;
		}
		i = generics.end;
		while (/\s/.test(text[i] ?? '')) {
			i++;
		}
	}
	if (text[i] === '(') {
		const group = balanced(text, i);
		if (!group) {
			return undefined;
		}
		return { params: group.body, paramsEnd: group.end, wrapper, typeArg };
	}
	// `props => ...`
	const single = /^([A-Za-z_$][\w$]*)\s*=>/.exec(text.slice(i, i + 80));
	if (single) {
		return { params: single[1], paramsEnd: i + single[0].length, wrapper, typeArg };
	}
	return undefined;
}

function propsFromFirstParam(text: string, params: string, body: string, typeArg: string | undefined, componentName: string, annotated: string | undefined): string[] {
	const first = splitTop(params, ',')[0] ?? '';
	const names: string[] = [];
	let typeText = typeArg ?? annotated ?? '';
	if (first.startsWith('{')) {
		const pattern = balanced(first, 0);
		if (pattern) {
			names.push(...patternKeys(pattern.body));
			const annotation = /^\s*:\s*([\s\S]+?)(?:\s*=\s*[\s\S]*)?$/.exec(first.slice(pattern.end));
			if (annotation && !typeText) {
				typeText = annotation[1].trim();
			}
		}
	} else if (/^[A-Za-z_$][\w$]*/.test(first)) {
		const paramName = /^([A-Za-z_$][\w$]*)/.exec(first)![1];
		const annotation = /^[A-Za-z_$][\w$]*\s*\??\s*:\s*([\s\S]+)$/.exec(first);
		if (annotation && !typeText) {
			typeText = annotation[1].trim();
		}
		const access = new RegExp(`\\b${paramName.replace(/\$/g, '\\$')}\\.([A-Za-z_$][\\w$]*)`, 'g');
		for (const match of body.matchAll(access)) {
			names.push(match[1]);
		}
		// `const { a, b } = props;`
		const destructured = new RegExp(`const\\s*\\{([^}]*)\\}\\s*=\\s*${paramName.replace(/\$/g, '\\$')}\\b`).exec(body);
		if (destructured) {
			names.push(...patternKeys(destructured[1]));
		}
	}
	names.push(...typeNames(text, typeText, componentName));
	return unique(names);
}

/** Member names of a prop type: an inline literal, a local interface/type, `React.FC<X>`, `PropsWithChildren<X>`. */
function typeNames(text: string, typeText: string, componentName: string): string[] {
	const names: string[] = [];
	const trimmed = typeText.trim();
	if (trimmed.startsWith('{')) {
		const body = balanced(trimmed, 0);
		if (body) {
			names.push(...typeMemberNames(body.body));
		}
	}
	// Each identifier in the annotation that names a local type: `Props`, `ButtonProps & Extra`, `Omit<Props, 'x'>`.
	for (const match of trimmed.matchAll(/\b([A-Za-z_$][\w$]*)\b/g)) {
		const id = match[1];
		if (/^(?:React|FC|FunctionComponent|PropsWithChildren|Omit|Pick|Partial|Required|ComponentProps|HTMLAttributes|string|number|boolean|void|any|unknown|null|undefined|Readonly)$/.test(id)) {
			continue;
		}
		names.push(...localTypeMembers(text, id));
	}
	if (names.length === 0 && !trimmed) {
		// No annotation: fall back to the conventional names.
		for (const candidate of [`${componentName}Props`, 'Props']) {
			const members = localTypeMembers(text, candidate);
			if (members.length > 0) {
				names.push(...members);
				break;
			}
		}
	}
	return names;
}

function isExportedLater(text: string, name: string): boolean {
	const escaped = name.replace(/\$/g, '\\$');
	return new RegExp(`(?:^|\\n)\\s*export\\s*\\{[^}]*\\b${escaped}\\b`).test(text) || new RegExp(`(?:^|\\n)\\s*export\\s+default\\s+${escaped}\\b`).test(text);
}

function extractReact(filePath: string, text: string, framework: 'react' | 'solid'): ExtractedComponent[] {
	const out: ExtractedComponent[] = [];
	const declarations: Array<{ index: number; exported: boolean; isDefault: boolean; name: string; headerEnd: number; isFunction: boolean }> = [];
	REACT_DECLARATION.lastIndex = 0;
	for (const match of text.matchAll(REACT_DECLARATION)) {
		const index = match.index ?? 0;
		const name = match[3] ?? match[4];
		if (!name) {
			continue;
		}
		declarations.push({
			index,
			exported: Boolean(match[1]),
			isDefault: Boolean(match[2]),
			name,
			headerEnd: index + match[0].length,
			isFunction: Boolean(match[3]),
		});
		if (declarations.length > 400) {
			break;
		}
	}
	// `export default function () {}` with a PascalCase file name.
	const anonymous = /^export\s+default\s+(?:async\s+)?function\s*\(/m.exec(text);
	const fileName = pascal(stem(filePath));
	if (anonymous && /^[A-Z]/.test(fileName) && !declarations.some(d => d.isDefault)) {
		declarations.push({ index: anonymous.index ?? 0, exported: true, isDefault: true, name: fileName, headerEnd: (anonymous.index ?? 0) + anonymous[0].length, isFunction: true });
	}
	for (const declaration of declarations) {
		if (out.length >= MAX_COMPONENTS_PER_FILE) {
			break;
		}
		const afterHeader = text.slice(declaration.headerEnd, declaration.headerEnd + BODY_WINDOW);
		const nextTop = NEXT_TOP_LEVEL.exec(afterHeader);
		const bodyText = nextTop ? afterHeader.slice(0, nextTop.index) : afterHeader;
		let params = '';
		let typeArg: string | undefined;
		let annotated: string | undefined;
		if (declaration.isFunction) {
			const open = text.lastIndexOf('(', declaration.headerEnd);
			const group = open === -1 ? undefined : balanced(text, open);
			params = group?.body ?? '';
		} else {
			// `const Name: React.FC<Props> = ...` keeps its annotation for the type lookup.
			const header = text.slice(declaration.index, declaration.headerEnd);
			const annotation = /:\s*([^=\n]+?)\s*=\s*$/.exec(header);
			annotated = annotation?.[1];
			const parsed = reactParams(text, declaration.headerEnd);
			if (!parsed) {
				continue;
			}
			// `const Foo = memo(Bar)` or `forwardRef(Bar)`: an alias of another component, not a new one.
			if (parsed.wrapper && /^[A-Za-z_$][\w$]*$/.test(parsed.params.trim()) && !/=>/.test(text.slice(parsed.paramsEnd, parsed.paramsEnd + 12)) && !/^\s*\{|^\s*=>/.test(text.slice(parsed.paramsEnd, parsed.paramsEnd + 8))) {
				continue;
			}
			params = parsed.params;
			typeArg = parsed.typeArg;
			if (annotated) {
				const generics = /<([\s\S]*)>/.exec(annotated);
				annotated = generics ? generics[1] : undefined;
			}
		}
		// A component returns JSX. Hooks, HOCs, type factories and plain PascalCase helpers do not.
		if (!JSX_RETURN.test(bodyText) && !/\b(?:createElement|jsx|jsxs)\s*\(/.test(bodyText)) {
			continue;
		}
		const exported = declaration.exported || isExportedLater(text, declaration.name);
		out.push({
			name: declaration.name,
			framework,
			props: propsFromFirstParam(text, params, bodyText, typeArg, declaration.name, annotated),
			line: lineOf(text, declaration.index),
			exported,
			kind: 'component',
		});
	}
	return out;
}

// ---------------------------------------------------------------------------------------------
// Svelte / Vue
// ---------------------------------------------------------------------------------------------

function scriptBlocks(text: string): Array<{ attrs: string; body: string; start: number }> {
	const blocks: Array<{ attrs: string; body: string; start: number }> = [];
	for (const match of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
		blocks.push({ attrs: match[1] ?? '', body: match[2] ?? '', start: match.index ?? 0 });
	}
	return blocks;
}

function extractSvelte(filePath: string, text: string): ExtractedComponent[] {
	const base = baseName(filePath);
	if (base.startsWith('+') || base.startsWith('__')) {
		return [];
	}
	const name = pascal(stem(filePath));
	if (!name) {
		return [];
	}
	const props: string[] = [];
	for (const block of scriptBlocks(text)) {
		if (/\bcontext\s*=\s*["']module["']|\bmodule\b/.test(block.attrs)) {
			continue;
		}
		for (const match of block.body.matchAll(/(?:^|[\s;{}])export\s+let\s+([A-Za-z_$][\w$]*)/g)) {
			props.push(match[1]);
		}
		for (const match of block.body.matchAll(/(?:let|const)\s*\{/g)) {
			const open = (match.index ?? 0) + match[0].length - 1;
			const pattern = balanced(block.body, open);
			if (!pattern) {
				continue;
			}
			const after = block.body.slice(pattern.end, pattern.end + 400);
			const rune = /^\s*(?::\s*([\s\S]*?))?=\s*\$props\s*\(\s*\)/.exec(after);
			if (rune) {
				props.push(...patternKeys(pattern.body));
				props.push(...typeNames(block.body, rune[1] ?? '', name));
			}
		}
		// `let props = $props()` has no names to list.
	}
	return [{ name, framework: 'svelte', props: unique(props), line: 1, exported: true, kind: 'component' }];
}

function vueName(filePath: string, text: string): string {
	const explicit = /(?:^|[\s,{])name\s*:\s*['"`]([^'"`]+)['"`]/.exec(text);
	if (explicit) {
		return pascal(explicit[1]);
	}
	const base = stem(filePath);
	if (/^index$/i.test(base)) {
		const parts = filePath.replace(/\\/g, '/').split('/');
		return pascal(parts[parts.length - 2] ?? base);
	}
	return pascal(base);
}

function extractVue(filePath: string, text: string): ExtractedComponent[] {
	const blocks = scriptBlocks(text);
	const name = vueName(filePath, blocks.map(block => block.body).join('\n'));
	if (!name) {
		return [];
	}
	const props: string[] = [];
	for (const block of blocks) {
		const body = block.body;
		for (const match of body.matchAll(/defineProps\s*(?=[<(])/g)) {
			let i = (match.index ?? 0) + match[0].length;
			if (body[i] === '<') {
				const generics = balanced(body, i);
				if (!generics) {
					continue;
				}
				const typeText = generics.body.trim();
				props.push(...typeNames(body, typeText, name));
				i = generics.end;
			}
			if (body[i] === '(') {
				const call = balanced(body, i);
				const arg = call?.body.trim() ?? '';
				if (arg.startsWith('[')) {
					const list = balanced(arg, 0);
					for (const item of splitTop(list?.body ?? '', ',')) {
						const literal = /^['"`]([^'"`]+)['"`]$/.exec(item);
						if (literal) {
							props.push(literal[1]);
						}
					}
				} else if (arg.startsWith('{')) {
					const object = balanced(arg, 0);
					props.push(...patternKeys(object?.body ?? '', false));
				}
			}
		}
		const option = /(?:^|[\s,{])props\s*:\s*([\[{])/.exec(body);
		if (option) {
			const open = (option.index ?? 0) + option[0].length - 1;
			const group = balanced(body, open);
			if (group) {
				if (option[1] === '[') {
					for (const item of splitTop(group.body, ',')) {
						const literal = /^['"`]([^'"`]+)['"`]$/.exec(item);
						if (literal) {
							props.push(literal[1]);
						}
					}
				} else {
					props.push(...patternKeys(group.body, false));
				}
			}
		}
	}
	return [{ name, framework: 'vue', props: unique(props), line: 1, exported: true, kind: 'component' }];
}

// ---------------------------------------------------------------------------------------------
// Angular
// ---------------------------------------------------------------------------------------------

function extractAngular(text: string): ExtractedComponent[] {
	const out: ExtractedComponent[] = [];
	for (const match of text.matchAll(/@Component\s*\(/g)) {
		if (out.length >= MAX_COMPONENTS_PER_FILE) {
			break;
		}
		const open = (match.index ?? 0) + match[0].length - 1;
		const call = balanced(text, open);
		if (!call) {
			continue;
		}
		const classMatch = /^\s*(?:(?:@\w+\s*\([^)]*\)|\/\/[^\n]*)\s*)*(export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/.exec(text.slice(call.end, call.end + 600));
		if (!classMatch) {
			continue;
		}
		const classStart = call.end + classMatch[0].length;
		const brace = text.indexOf('{', classStart);
		const classBody = brace === -1 ? undefined : balanced(text, brace);
		const body = classBody?.body ?? '';
		const props: string[] = [];
		for (const input of body.matchAll(/@Input\s*\(([^)]*)\)\s*(?:set\s+)?([A-Za-z_$][\w$]*)/g)) {
			const alias = /['"]([\w$-]+)['"]/.exec(input[1] ?? '');
			props.push(alias?.[1] ?? input[2]);
		}
		for (const signal of body.matchAll(/(?:^|\n)\s*(?:readonly\s+)?([A-Za-z_$][\w$]*)\s*=\s*input(?:\.required)?\s*[<(]/g)) {
			props.push(signal[1]);
		}
		for (const decorated of body.matchAll(/(?:^|\n)\s*@Output\s*\(\s*\)\s*([A-Za-z_$][\w$]*)/g)) {
			props.push(decorated[1]);
		}
		const selector = /\bselector\s*:\s*['"`]([^'"`]+)['"`]/.exec(call.body)?.[1];
		out.push({
			name: classMatch[2],
			framework: 'angular',
			props: unique(props),
			line: lineOf(text, match.index ?? 0),
			exported: Boolean(classMatch[1]),
			kind: 'component',
			...(selector ? { selector } : {}),
		});
	}
	return out;
}

// ---------------------------------------------------------------------------------------------
// Public extractor
// ---------------------------------------------------------------------------------------------

/**
 * Components defined in one file. Pure and bounded; a file that is not a UI file returns [].
 * React components are PascalCase functions or arrow functions (also `forwardRef` and `memo`) that return JSX.
 * A hook (`useX`), an HOC (`withX`), a type, or a PascalCase helper without JSX is not a component.
 */
export function extractComponents(filePath: string, text: string): ExtractedComponent[] {
	if (!text) {
		return [];
	}
	const source = text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text;
	const lower = filePath.toLowerCase();
	try {
		if (lower.endsWith('.svelte')) {
			return extractSvelte(filePath, source);
		}
		if (lower.endsWith('.vue')) {
			return extractVue(filePath, source);
		}
		if (/\.(?:ts|js)$/.test(lower) || /\.component\.[tj]s$/.test(lower)) {
			return source.includes('@Component') ? extractAngular(source) : [];
		}
		if (/\.(?:tsx|jsx)$/.test(lower)) {
			const solid = /from\s+['"]solid-js(?:\/[\w-]+)?['"]/.test(source);
			return extractReact(filePath, source, solid ? 'solid' : 'react');
		}
	} catch {
		return [];
	}
	return [];
}

/** The `signature` the code index stores for a component symbol. */
export function componentSignature(component: Pick<ExtractedComponent, 'props' | 'framework'>): string {
	return `props=${component.props.join(',')}; framework=${component.framework}`;
}

/** Parses `props=a,b; framework=react` back into its parts. Undefined when it is not a component signature. */
export function parseComponentSignature(signature: string): { props: string[]; framework: string } | undefined {
	const match = /^props=([^;]*);\s*framework=(\w+)/.exec(signature.trim());
	if (!match) {
		return undefined;
	}
	return { props: match[1].split(',').map(item => item.trim()).filter(Boolean), framework: match[2] };
}

// ---------------------------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------------------------

export interface CatalogFileInput {
	path: string;
	/** File text. Used when `components` is not given. */
	content?: string;
	components?: readonly ExtractedComponent[];
	/** Workspace-relative paths this file imports (already resolved). */
	imports?: readonly string[];
}

export interface CatalogEntry {
	name: string;
	path: string;
	line: number;
	framework: ComponentFramework;
	props: string[];
	exported: boolean;
	importers: number;
	shared: boolean;
}

export const SHARED_DIR = /(?:^|\/)(?:ui|common|shared|primitives|atoms)\//i;
export const SHARED_IMPORTERS = 3;

function normalizePath(filePath: string): string {
	return filePath.replace(/\\/g, '/').replace(/^\.\//, '');
}

/** Drops the extension and a trailing `/index`, so `a/Button.tsx` and an import resolving to `a/Button` meet. */
function moduleKey(filePath: string): string {
	return normalizePath(filePath).replace(/\.(?:tsx?|jsx?|mjs|cjs|svelte|vue)$/, '').replace(/\/index$/, '');
}

/**
 * Catalog of exported components ranked by importer count (then shared first, then name).
 * Importers are distinct files whose `imports` resolve to the component's file.
 */
export function buildComponentCatalog(files: readonly CatalogFileInput[], options: { limit?: number } = {}): CatalogEntry[] {
	const importersByModule = new Map<string, Set<string>>();
	for (const file of files) {
		const from = normalizePath(file.path);
		for (const target of file.imports ?? []) {
			if (!target) {
				continue;
			}
			const key = moduleKey(target);
			let set = importersByModule.get(key);
			if (!set) {
				set = new Set();
				importersByModule.set(key, set);
			}
			if (moduleKey(from) !== key) {
				set.add(from);
			}
		}
	}
	const entries: CatalogEntry[] = [];
	for (const file of files) {
		const components = file.components ?? extractComponents(file.path, file.content ?? '');
		const exported = components.filter(component => component.exported);
		const usable = exported.length > 0 ? exported : components.length === 1 ? components : [];
		const normalized = normalizePath(file.path);
		const importers = importersByModule.get(moduleKey(normalized))?.size ?? 0;
		for (const component of usable) {
			entries.push({
				name: component.name,
				path: normalized,
				line: component.line,
				framework: component.framework,
				props: [...component.props],
				exported: component.exported,
				importers,
				shared: SHARED_DIR.test(normalized) || importers >= SHARED_IMPORTERS,
			});
		}
	}
	entries.sort((a, b) => b.importers - a.importers || Number(b.shared) - Number(a.shared) || a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
	return entries.slice(0, Math.max(1, options.limit ?? 2_000));
}

export interface FindComponentsOptions {
	query?: string;
	dir?: string;
	limit?: number;
}

/** Filters a catalog by name/path/prop text and directory. Order (importers) is kept. */
export function filterCatalog(catalog: readonly CatalogEntry[], options: FindComponentsOptions = {}): CatalogEntry[] {
	const dir = normalizePath(options.dir ?? '').replace(/\/+$/, '');
	const needles = (options.query ?? '').toLowerCase().split(/[\s,]+/).filter(Boolean);
	return catalog.filter(entry => {
		if (dir && !(`/${entry.path}/`).includes(`/${dir}/`) && !entry.path.startsWith(`${dir}/`)) {
			return false;
		}
		if (needles.length === 0) {
			return true;
		}
		const haystack = `${entry.name} ${entry.path} ${entry.props.join(' ')}`.toLowerCase();
		const words = wordsOf(entry.name).join(' ');
		return needles.every(needle => haystack.includes(needle) || words.includes(needle));
	});
}

/** Tool output: one line per component, `Name  path:line  props  importers`. */
export function formatComponentCatalog(entries: readonly CatalogEntry[], options: { limit?: number; total?: number } = {}): string {
	const limit = Math.max(1, Math.min(200, options.limit ?? 30));
	if (entries.length === 0) {
		return 'No components found.';
	}
	const shown = entries.slice(0, limit);
	const lines = shown.map(entry => {
		const props = entry.props.length > 0 ? entry.props.slice(0, 12).join(', ') + (entry.props.length > 12 ? ', …' : '') : 'none';
		return `${entry.name}${entry.shared ? ' [shared]' : ''}  ${entry.path}:${entry.line}  props: ${props}  importers: ${entry.importers}  (${entry.framework})`;
	});
	const total = options.total ?? entries.length;
	const more = total > shown.length ? `\n…${total - shown.length} more; narrow with query or dir.` : '';
	return `${shown.length} component${shown.length === 1 ? '' : 's'}, most imported first:\n${lines.join('\n')}${more}`;
}

// ---------------------------------------------------------------------------------------------
// Similarity (5.6.F1)
// ---------------------------------------------------------------------------------------------

/** Canonical word for common abbreviations and near-synonyms. Both sides are mapped before comparing. */
const SYNONYMS: Record<string, string> = {
	btn: 'button',
	button: 'button',
	modal: 'dialog',
	dialog: 'dialog',
	popup: 'dialog',
	popover: 'dialog',
	dropdown: 'select',
	select: 'select',
	combobox: 'select',
	picker: 'select',
	input: 'input',
	textfield: 'input',
	textbox: 'input',
	field: 'input',
	txt: 'input',
	card: 'card',
	panel: 'card',
	tile: 'card',
	img: 'image',
	image: 'image',
	picture: 'image',
	nav: 'navigation',
	navbar: 'navigation',
	navigation: 'navigation',
	menu: 'menu',
	chk: 'checkbox',
	checkbox: 'checkbox',
	tooltip: 'tooltip',
	tip: 'tooltip',
	toast: 'toast',
	snackbar: 'toast',
	notification: 'toast',
	spinner: 'loader',
	loader: 'loader',
	loading: 'loader',
	avatar: 'avatar',
	pic: 'avatar',
	badge: 'badge',
	chip: 'badge',
	tag: 'badge',
	alert: 'alert',
	banner: 'alert',
};

/** `ButtonGroup` -> ['button','group']; `btn_primary` -> ['btn','primary']; `HTMLTable` -> ['html','table']. */
export function wordsOf(name: string): string[] {
	return name
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
		.split(/[^A-Za-z0-9]+/)
		.filter(Boolean)
		.map(word => word.toLowerCase());
}

function canonicalWords(name: string): string[] {
	const words = wordsOf(name).map(word => SYNONYMS[word] ?? word);
	// "TextField" splits into text+field; also try the joined form.
	const joined = wordsOf(name).join('');
	const whole = SYNONYMS[joined];
	return whole ? [whole] : words;
}

export function levenshtein(a: string, b: string): number {
	if (a === b) {
		return 0;
	}
	if (a.length === 0 || b.length === 0) {
		return Math.max(a.length, b.length);
	}
	let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		const current = [i];
		for (let j = 1; j <= b.length; j++) {
			current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
		}
		previous = current;
	}
	return previous[b.length];
}

/** 0..1 similarity of two single words: equal 1, otherwise 1 - distance/length, only when the words are long enough to mean it. */
function wordSimilarity(a: string, b: string): number {
	if (a === b) {
		return 1;
	}
	if (Math.min(a.length, b.length) < 4) {
		return 0;
	}
	// Plural and tense endings.
	const ratio = 1 - levenshtein(a, b) / Math.max(a.length, b.length);
	return ratio >= 0.75 ? ratio : 0;
}

/** Name similarity 0..1 on canonical words. `Btn`~`Button` 1, `ButtonGroup`~`Button` about 0.5, `Table`~`Tab` 0. */
export function nameSimilarity(a: string, b: string): number {
	const left = canonicalWords(a);
	const right = canonicalWords(b);
	if (left.length === 0 || right.length === 0) {
		return 0;
	}
	if (left.join('') === right.join('')) {
		return 1;
	}
	let matched = 0;
	const used = new Set<number>();
	for (const word of left) {
		let best = 0;
		let bestIndex = -1;
		right.forEach((other, index) => {
			if (used.has(index)) {
				return;
			}
			const score = wordSimilarity(word, other);
			if (score > best) {
				best = score;
				bestIndex = index;
			}
		});
		if (bestIndex !== -1) {
			used.add(bestIndex);
			matched += best;
		}
	}
	// Dice coefficient over words: extra words on one side lower the score.
	return (2 * matched) / (left.length + right.length);
}

/** Jaccard overlap of two prop lists, 0 when either is empty. */
export function propsOverlap(a: readonly string[], b: readonly string[]): number {
	const left = new Set(a.map(item => item.toLowerCase()).filter(item => item !== 'children' && item !== 'class' && item !== 'classname' && item !== 'style'));
	const right = new Set(b.map(item => item.toLowerCase()).filter(item => item !== 'children' && item !== 'class' && item !== 'classname' && item !== 'style'));
	if (left.size === 0 || right.size === 0) {
		return 0;
	}
	let shared = 0;
	for (const item of left) {
		if (right.has(item)) {
			shared++;
		}
	}
	return shared / (left.size + right.size - shared);
}

export interface SimilarComponent {
	name: string;
	path: string;
	line: number;
	props: string[];
	importers: number;
	score: number;
	reason: string;
}

/** A candidate is worth a warning at this score or higher. */
export const SIMILARITY_THRESHOLD = 0.8;

/**
 * Existing components that look like the one about to be created, best first.
 * Score = name similarity, raised a little by shared props (and by shared status); an exact name match is 1.
 * Names compare equal after case/abbreviation/synonym normalisation (Btn = Button, Modal = Dialog, Card = Panel).
 */
export function findSimilarComponents(
	newName: string,
	newProps: readonly string[],
	catalog: readonly CatalogEntry[],
	options: { threshold?: number; limit?: number } = {},
): SimilarComponent[] {
	const threshold = options.threshold ?? SIMILARITY_THRESHOLD;
	const out: SimilarComponent[] = [];
	const same = newName.toLowerCase();
	for (const entry of catalog) {
		const name = nameSimilarity(newName, entry.name);
		if (name === 0) {
			continue;
		}
		const overlap = propsOverlap(newProps, entry.props);
		// Props agree: lift a near name. Props disagree wildly on equal names: the name still counts.
		const score = Math.min(1, name + (name >= 0.5 ? overlap * 0.1 : 0) + (entry.shared && name >= 0.75 ? 0.02 : 0));
		if (score < threshold) {
			continue;
		}
		const reasons: string[] = [];
		if (entry.name.toLowerCase() === same) {
			reasons.push('same name');
		} else if (name >= 0.99) {
			reasons.push('same name after normalising abbreviations/synonyms');
		} else {
			reasons.push(`similar name (${Math.round(name * 100)}%)`);
		}
		if (overlap > 0) {
			reasons.push(`${Math.round(overlap * 100)}% of props shared`);
		}
		if (entry.shared) {
			reasons.push('shared component');
		}
		out.push({
			name: entry.name,
			path: entry.path,
			line: entry.line,
			props: entry.props,
			importers: entry.importers,
			score: Math.round(score * 100) / 100,
			reason: reasons.join(', '),
		});
	}
	out.sort((a, b) => b.score - a.score || b.importers - a.importers || a.name.localeCompare(b.name));
	return out.slice(0, Math.max(1, options.limit ?? 3));
}

// ---------------------------------------------------------------------------------------------
// Reuse nudge
// ---------------------------------------------------------------------------------------------

/** `TEENVA_COMPONENT_REUSE=0|off|false|no` turns the reuse checks off. */
export function componentReuseEnabled(env: Record<string, string | undefined> = process.env): boolean {
	return !/^(0|off|false|no)$/i.test((env.TEENVA_COMPONENT_REUSE ?? '').trim());
}

/** Files that never trigger the check: tests, stories, mocks, fixtures, snapshots. */
export function isReuseExemptPath(filePath: string): boolean {
	const normalized = normalizePath(filePath);
	return /(?:\.|-|_)(?:test|spec|stories|story|mock|mocks|fixture|fixtures|snap|e2e|cy)\.[a-z]+$/i.test(normalized)
		|| /(?:^|\/)(?:__tests__|__mocks__|__fixtures__|__snapshots__|tests?|e2e|cypress|stories|storybook|fixtures|mocks)\//i.test(normalized);
}

export interface NewComponent {
	name: string;
	props: string[];
	framework: ComponentFramework;
}

/**
 * The component a file write would create, or undefined when it creates none.
 * Content decides first (it defines a component); a PascalCase file name in a component directory is the fallback
 * for an empty or not-yet-parsable body.
 */
export function newComponentFromWrite(filePath: string, content: string): NewComponent | undefined {
	if (isReuseExemptPath(filePath) || !/\.(?:tsx|jsx|svelte|vue)$/i.test(filePath)) {
		return undefined;
	}
	const found = extractComponents(filePath, content).filter(component => component.exported);
	const pick = found.find(component => component.name.toLowerCase() === stem(filePath).toLowerCase()) ?? found[0] ?? extractComponents(filePath, content)[0];
	if (pick) {
		return { name: pick.name, props: pick.props, framework: pick.framework };
	}
	const base = stem(filePath);
	if (/^[A-Z][A-Za-z0-9]+$/.test(base) && /(?:^|\/)(?:components?|ui|common|shared|widgets|primitives|atoms|molecules|organisms)\//i.test(normalizePath(filePath))) {
		return { name: base, props: [], framework: filePath.endsWith('.svelte') ? 'svelte' : filePath.endsWith('.vue') ? 'vue' : 'react' };
	}
	return undefined;
}

/**
 * Message for a create that looks like it duplicates a component, or undefined when it does not.
 * `blockedOnce` wording is used by the editor guard; the standalone runtime appends it as a note.
 */
export function reuseNudge(filePath: string, content: string, catalog: readonly CatalogEntry[], options: { threshold?: number } = {}): string | undefined {
	if (!componentReuseEnabled() || catalog.length === 0) {
		return undefined;
	}
	const created = newComponentFromWrite(filePath, content);
	if (!created) {
		return undefined;
	}
	const target = normalizePath(filePath);
	const candidates = findSimilarComponents(created.name, created.props, catalog.filter(entry => entry.path !== target), { threshold: options.threshold, limit: 3 });
	if (candidates.length === 0) {
		return undefined;
	}
	const list = candidates.map(candidate => {
		const props = candidate.props.length > 0 ? candidate.props.slice(0, 8).join(', ') : 'none';
		return `- ${candidate.name} at ${candidate.path}:${candidate.line} (props: ${props}; ${candidate.importers} importer${candidate.importers === 1 ? '' : 's'}; ${candidate.reason})`;
	});
	return `Blocked once: ${filePath} creates component \`${created.name}\`, and the workspace already has similar components:\n${list.join('\n')}\nReuse or extend one of these (add a prop or a variant) instead of adding a look-alike. If a new component is really needed, repeat the same create and it will go through.`;
}

// ---------------------------------------------------------------------------------------------
// Code index hook
// ---------------------------------------------------------------------------------------------

/** Symbols for the code index: `kind: 'component'`, `signature` = `props=a,b,c; framework=react`. `TEENVA_COMPONENT_INDEX=0` turns it off. */
export function componentSymbols(
	filePath: string,
	content: string,
	env: Record<string, string | undefined> = process.env,
): Array<{ name: string; kind: string; startLine: number; endLine: number; signature: string; exported: boolean }> {
	if (/^(0|off|false|no)$/i.test((env.TEENVA_COMPONENT_INDEX ?? '').trim())) {
		return [];
	}
	return extractComponents(filePath, content).map(component => ({
		name: component.name,
		kind: 'component',
		startLine: component.line,
		endLine: component.line,
		signature: componentSignature(component),
		exported: component.exported,
	}));
}

/** Anything with `CodeIntel.rows`: a SELECT-only row reader over the code index. */
export interface IndexRows {
	rows<T>(sql: string, ...params: Array<string | number>): T[];
}

/** Catalog from the code index: component symbols (with the `props=...` signature) and per-file importer counts. */
export function catalogFromIndex(intel: IndexRows, options: { limit?: number } = {}): CatalogEntry[] {
	const symbols = intel.rows<{ path: string; name: string; start_line: number; signature: string; exported: number }>(
		"SELECT path, name, start_line, signature, exported FROM symbols WHERE kind = 'component' AND signature LIKE 'props=%' LIMIT 5000",
	);
	if (symbols.length === 0) {
		return [];
	}
	const importerRows = intel.rows<{ resolved: string; n: number }>(
		"SELECT resolved, COUNT(DISTINCT path) AS n FROM imports WHERE resolved != '' GROUP BY resolved",
	);
	const importers = new Map<string, number>();
	for (const row of importerRows) {
		const key = moduleKey(row.resolved);
		importers.set(key, (importers.get(key) ?? 0) + row.n);
	}
	const files = new Map<string, CatalogFileInput>();
	for (const row of symbols) {
		const parsed = parseComponentSignature(row.signature);
		if (!parsed) {
			continue;
		}
		const file = files.get(row.path) ?? { path: row.path, components: [], imports: [] };
		(file.components as ExtractedComponent[]).push({
			name: row.name,
			framework: parsed.framework as ComponentFramework,
			props: parsed.props,
			line: row.start_line,
			exported: row.exported === 1,
			kind: 'component',
		});
		files.set(row.path, file);
	}
	const catalog = buildComponentCatalog([...files.values()], options);
	return catalog.map(entry => {
		const count = importers.get(moduleKey(entry.path)) ?? 0;
		return { ...entry, importers: count, shared: SHARED_DIR.test(entry.path) || count >= SHARED_IMPORTERS };
	}).sort((a, b) => b.importers - a.importers || Number(b.shared) - Number(a.shared) || a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------------------------
// Files a tool call creates
// ---------------------------------------------------------------------------------------------

/**
 * Files an editor tool call creates, with their text: `create_file` (`filePath`, `content`) and the
 * `*** Add File:` blocks of `apply_patch`. Other tools return [].
 */
export function newFilesFromToolCall(toolName: string, input: unknown): Array<{ path: string; content: string }> {
	const name = toolName.replace(/^copilot_/, '');
	const record = input && typeof input === 'object' ? input as Record<string, unknown> : {};
	if (/^(create_?file|createFile)$/i.test(name)) {
		const target = typeof record.filePath === 'string' ? record.filePath : typeof record.path === 'string' ? record.path : '';
		return target && typeof record.content === 'string' ? [{ path: target, content: record.content }] : [];
	}
	if (/^(apply_?patch|applyPatch)$/i.test(name) && typeof record.input === 'string') {
		const out: Array<{ path: string; content: string }> = [];
		let current: { path: string; lines: string[] } | undefined;
		const flush = () => {
			if (current) {
				out.push({ path: current.path, content: current.lines.join('\n') });
			}
			current = undefined;
		};
		for (const line of record.input.split('\n')) {
			const add = /^\*\*\* Add File:\s*(.+?)\s*$/.exec(line);
			if (add) {
				flush();
				current = { path: add[1], lines: [] };
			} else if (/^\*\*\* /.test(line)) {
				flush();
			} else if (current && line.startsWith('+')) {
				current.lines.push(line.slice(1));
			}
		}
		flush();
		return out.slice(0, 20);
	}
	return [];
}
