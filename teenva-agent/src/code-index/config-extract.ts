/**
 * Structured configuration: package.json scripts, tsconfig, docker-compose, GitHub workflows, Kubernetes manifests,
 * pyproject scripts, Dockerfile and Makefile. Also where code reads environment variables.
 * Line- and indent-based readers, not a YAML parser. They read keys and names, never secret values.
 */

import type { ExtractedChunk, ExtractedRef, ExtractedSymbol } from './extract.ts';

export interface ConfigExtraction {
	symbols: ExtractedSymbol[];
	chunks: Array<Pick<ExtractedChunk, 'symbol' | 'startLine' | 'text'>>;
}

function baseName(filePath: string): string {
	return filePath.replace(/\\/g, '/').split('/').pop() ?? '';
}

function lineOf(content: string, index: number): number {
	let line = 1;
	for (let i = 0; i < index && i < content.length; i++) {
		if (content.charCodeAt(i) === 10) {
			line++;
		}
	}
	return line;
}

export function extractConfig(filePath: string, content: string): ConfigExtraction {
	const normalized = filePath.replace(/\\/g, '/');
	const base = baseName(normalized);
	const lower = base.toLowerCase();
	const result: ConfigExtraction = { symbols: [], chunks: [] };
	const add = (name: string, kind: string, startLine: number, text: string, endLine = startLine) => {
		result.symbols.push({ name, kind, startLine, endLine });
		result.chunks.push({ symbol: name, startLine, text: text.slice(0, 1_000) });
	};
	if (lower === 'package.json') {
		packageScripts(content, add);
	} else if (/^(?:ts|js)config(?:\.[\w-]+)?\.json$/.test(lower)) {
		tsconfigKeys(content, add);
	} else if (/^(?:docker-)?compose(?:\.[\w-]+)?\.ya?ml$/.test(lower)) {
		composeServices(content, add);
	} else if (/(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$/.test(normalized)) {
		workflowJobs(content, add);
	} else if (lower === 'pyproject.toml') {
		pyprojectScripts(content, add);
	} else if (lower === 'dockerfile' || lower.startsWith('dockerfile.')) {
		dockerfile(content, add);
	} else if (lower === 'makefile') {
		makefileTargets(content, add);
	} else if (/\.ya?ml$/.test(lower) && /^apiVersion:/m.test(content) && /^kind:/m.test(content)) {
		kubernetesResources(content, add);
	}
	result.symbols.splice(120);
	result.chunks.splice(120);
	return result;
}

type Add = (name: string, kind: string, startLine: number, text: string, endLine?: number) => void;

function packageScripts(content: string, add: Add): void {
	let parsed: { scripts?: Record<string, unknown> };
	try {
		parsed = JSON.parse(content) as { scripts?: Record<string, unknown> };
	} catch {
		return;
	}
	for (const [name, command] of Object.entries(parsed.scripts ?? {})) {
		const index = content.indexOf(`"${name}"`);
		add(`script:${name}`, 'script', index < 0 ? 1 : lineOf(content, index), `${name}: ${String(command)}`);
	}
}

function tsconfigKeys(content: string, add: Add): void {
	let parsed: { extends?: unknown; compilerOptions?: Record<string, unknown>; include?: unknown; references?: unknown };
	try {
		parsed = JSON.parse(content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1')) as typeof parsed;
	} catch {
		return;
	}
	const line = (key: string) => {
		const index = content.indexOf(`"${key}"`);
		return index < 0 ? 1 : lineOf(content, index);
	};
	if (typeof parsed.extends === 'string') {
		add('tsconfig:extends', 'config-key', line('extends'), `extends: ${parsed.extends}`);
	}
	for (const [key, value] of Object.entries(parsed.compilerOptions ?? {})) {
		if (key === 'paths' && value && typeof value === 'object') {
			for (const [alias, targets] of Object.entries(value as Record<string, unknown>)) {
				add(`tsconfig:paths ${alias}`, 'config-key', line(alias), `paths ${alias} -> ${JSON.stringify(targets)}`);
			}
		} else {
			add(`tsconfig:${key}`, 'config-key', line(key), `${key}: ${JSON.stringify(value)}`);
		}
	}
	if (Array.isArray(parsed.references)) {
		add('tsconfig:references', 'config-key', line('references'), `references: ${JSON.stringify(parsed.references)}`);
	}
}

/** The block under `key:` at `indent` spaces: its line index range, ending at the next line with indent <= `indent`. */
function yamlBlock(lines: string[], start: number, indent: number): number {
	let end = start + 1;
	while (end < lines.length && (lines[end].trim() === '' || lines[end].trim().startsWith('#') || /^\s*/.exec(lines[end])![0].length > indent)) {
		end++;
	}
	return end;
}

function yamlChildren(lines: string[], from: number, to: number, indent: number): Array<{ name: string; start: number; end: number }> {
	const out: Array<{ name: string; start: number; end: number }> = [];
	for (let i = from; i < to; i++) {
		const match = /^(\s*)(?:- )?["']?([\w./-]+)["']?\s*:/.exec(lines[i]);
		if (match && match[1].length === indent) {
			out.push({ name: match[2], start: i, end: yamlBlock(lines, i, indent) });
		}
	}
	return out;
}

function composeServices(content: string, add: Add): void {
	const lines = content.split('\n');
	const servicesAt = lines.findIndex(line => /^services\s*:/.test(line));
	if (servicesAt < 0) {
		return;
	}
	const servicesEnd = yamlBlock(lines, servicesAt, 0);
	const first = lines.slice(servicesAt + 1, servicesEnd).find(line => line.trim() && !line.trim().startsWith('#'));
	const indent = first ? /^\s*/.exec(first)![0].length : 2;
	for (const service of yamlChildren(lines, servicesAt + 1, servicesEnd, indent)) {
		const block = lines.slice(service.start + 1, service.end);
		const facts: string[] = [];
		for (const line of block) {
			const image = /^\s*image\s*:\s*(\S+)/.exec(line);
			const build = /^\s*build\s*:\s*(\S+)/.exec(line);
			const port = /^\s*-\s*["']?(\d+:\d+(?:\/\w+)?)["']?\s*$/.exec(line);
			const dependency = /^\s{0,}-\s*(\w[\w-]*)\s*$/.exec(line);
			if (image) {
				facts.push(`image ${image[1]}`);
			}
			if (build) {
				facts.push(`build ${build[1]}`);
			}
			if (port) {
				facts.push(`port ${port[1]}`);
			}
			if (dependency && block.some(item => /depends_on\s*:/.test(item)) && !port) {
				facts.push(`links ${dependency[1]}`);
			}
		}
		const envKeys = [...block.join('\n').matchAll(/^\s*(?:-\s*)?([A-Z][A-Z0-9_]{2,})\s*[=:]/gm)].map(item => item[1]);
		if (envKeys.length > 0) {
			facts.push(`env ${[...new Set(envKeys)].slice(0, 20).join(',')}`);
		}
		add(`service:${service.name}`, 'service', service.start + 1, `${service.name}: ${facts.join('; ')}`, service.end);
	}
}

function workflowJobs(content: string, add: Add): void {
	const lines = content.split('\n');
	const name = /^name\s*:\s*(.+)$/m.exec(content)?.[1]?.trim().replace(/^["']|["']$/g, '');
	if (name) {
		add(`workflow:${name}`, 'ci-workflow', lineOf(content, content.indexOf(name)), `workflow ${name}`);
	}
	const jobsAt = lines.findIndex(line => /^jobs\s*:/.test(line));
	if (jobsAt < 0) {
		return;
	}
	const jobsEnd = yamlBlock(lines, jobsAt, 0);
	const first = lines.slice(jobsAt + 1, jobsEnd).find(line => line.trim() && !line.trim().startsWith('#'));
	const indent = first ? /^\s*/.exec(first)![0].length : 2;
	for (const job of yamlChildren(lines, jobsAt + 1, jobsEnd, indent)) {
		const block = lines.slice(job.start + 1, job.end).join('\n');
		const uses = [...block.matchAll(/uses\s*:\s*([^\s#]+)/g)].map(item => item[1]).slice(0, 8);
		const runs = [...block.matchAll(/run\s*:\s*([^\n|>]+)/g)].map(item => item[1].trim()).slice(0, 6);
		const needs = /needs\s*:\s*\[?([^\]\n]+)/.exec(block)?.[1]?.trim();
		add(`job:${job.name}`, 'ci-job', job.start + 1, `job ${job.name}${needs ? ` needs ${needs}` : ''}\nuses: ${uses.join(', ')}\nrun: ${runs.join(' | ')}`, job.end);
	}
}

function kubernetesResources(content: string, add: Add): void {
	let offset = 0;
	for (const document of content.split(/^---\s*$/m)) {
		const kind = /^kind\s*:\s*(\w+)/m.exec(document)?.[1];
		const name = /^metadata\s*:\s*\n(?:\s+[\w.-]+\s*:[^\n]*\n)*?\s+name\s*:\s*["']?([\w.-]+)/m.exec(document)?.[1];
		if (kind && name) {
			add(`${kind}/${name}`, 'k8s-resource', lineOf(content, offset + document.indexOf('kind')), `${kind} ${name}`);
		}
		offset += document.length + 4;
	}
}

function pyprojectScripts(content: string, add: Add): void {
	for (const header of ['project.scripts', 'tool.poetry.scripts']) {
		const match = new RegExp(`^\\[${header.replace(/\./g, '\\.')}\\]\\s*$([\\s\\S]*?)(?=^\\[|$(?![\\s\\S]))`, 'm').exec(content);
		if (!match) {
			continue;
		}
		const base = lineOf(content, match.index);
		match[1].split('\n').forEach((line, offset) => {
			const entry = /^\s*([\w.-]+)\s*=\s*["']([^"']+)["']/.exec(line);
			if (entry) {
				add(`script:${entry[1]}`, 'script', base + offset, `${entry[1]} = ${entry[2]}`);
			}
		});
	}
}

function dockerfile(content: string, add: Add): void {
	content.split('\n').forEach((line, index) => {
		const stage = /^FROM\s+(\S+)(?:\s+AS\s+(\w+))?/i.exec(line);
		if (stage) {
			add(`docker-stage:${stage[2] ?? stage[1]}`, 'docker-stage', index + 1, `FROM ${stage[1]}${stage[2] ? ` AS ${stage[2]}` : ''}`);
		}
		const expose = /^EXPOSE\s+(.+)$/i.exec(line);
		if (expose) {
			add(`docker-expose:${expose[1].trim()}`, 'config-key', index + 1, `EXPOSE ${expose[1].trim()}`);
		}
		const entry = /^(?:CMD|ENTRYPOINT)\s+(.+)$/i.exec(line);
		if (entry) {
			add('docker-entrypoint', 'config-key', index + 1, line.trim());
		}
	});
}

function makefileTargets(content: string, add: Add): void {
	content.split('\n').forEach((line, index) => {
		const target = /^([A-Za-z0-9_.-]+)\s*:(?!=)\s*([^\n#]*)/.exec(line);
		if (target && !target[1].startsWith('.')) {
			add(`make:${target[1]}`, 'make-target', index + 1, `${target[1]}: ${target[2].trim()}`);
		}
	});
}

// Environment variable use ---------------------------------------------------------------------------------------

const ENV_USE_PATTERNS: RegExp[] = [
	/process\.env\.([A-Za-z_]\w*)/g,
	/process\.env\[\s*['"`]([A-Za-z_]\w*)['"`]\s*\]/g,
	/import\.meta\.env\.([A-Za-z_]\w*)/g,
	/Deno\.env\.get\s*\(\s*['"]([A-Za-z_]\w*)['"]/g,
	/os\.environ(?:\.get)?\s*[[(]\s*['"]([A-Za-z_]\w*)['"]/g,
	/os\.getenv\s*\(\s*['"]([A-Za-z_]\w*)['"]/g,
	/env::var(?:_os)?\s*\(\s*"([A-Za-z_]\w*)"/g,
	/(?:System\.getenv|os\.Getenv|getenv|Environment\.GetEnvironmentVariable)\s*\(\s*"([A-Za-z_]\w*)"/g,
	/\bENV\[\s*['"]([A-Za-z_]\w*)['"]\s*\]/g,
	/\$_ENV\[\s*['"]([A-Za-z_]\w*)['"]\s*\]/g,
];

/** Environment variables the code reads. Each one is a ref of kind `env-use`, matched later against `env-key` symbols. */
export function extractEnvUsage(content: string): ExtractedRef[] {
	const out: ExtractedRef[] = [];
	const seen = new Set<string>();
	for (const pattern of ENV_USE_PATTERNS) {
		for (const match of content.matchAll(pattern)) {
			const name = match[1];
			if (!name || seen.has(name)) {
				continue;
			}
			seen.add(name);
			out.push({ name, kind: 'env-use', startLine: lineOf(content, match.index ?? 0) });
		}
	}
	return out.slice(0, 60);
}
