/**
 * Dependency manifests: package.json, requirements.txt, pyproject.toml, go.mod, Cargo.toml, pom.xml.
 * Reads names and versions only. Pure parsers, no filesystem access.
 */

import type { ExtractedPackage } from './types.ts';

function baseName(filePath: string): string {
	return filePath.replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? '';
}

export function isManifestPath(filePath: string): boolean {
	const base = baseName(filePath);
	return base === 'package.json' || base === 'pyproject.toml' || base === 'go.mod' || base === 'cargo.toml'
		|| base === 'pom.xml' || /^requirements[\w.-]*\.txt$/.test(base);
}

export function extractPackages(filePath: string, content: string): ExtractedPackage[] {
	const base = baseName(filePath);
	let out: ExtractedPackage[] = [];
	if (base === 'package.json') {
		out = fromPackageJson(content);
	} else if (base === 'pyproject.toml') {
		out = fromPyproject(content);
	} else if (/^requirements[\w.-]*\.txt$/.test(base)) {
		out = fromRequirements(content, base.includes('dev') || base.includes('test') ? 'dev' : 'runtime');
	} else if (base === 'go.mod') {
		out = fromGoMod(content);
	} else if (base === 'cargo.toml') {
		out = fromCargo(content);
	} else if (base === 'pom.xml') {
		out = fromPom(content);
	}
	return out.slice(0, 500);
}

function fromPackageJson(content: string): ExtractedPackage[] {
	let parsed: Record<string, unknown>;
	try {
		parsed = JSON.parse(content) as Record<string, unknown>;
	} catch {
		return [];
	}
	const out: ExtractedPackage[] = [];
	for (const [field, kind] of [['dependencies', 'runtime'], ['devDependencies', 'dev'], ['peerDependencies', 'peer'], ['optionalDependencies', 'optional']] as const) {
		const table = parsed[field];
		if (table && typeof table === 'object') {
			for (const [name, version] of Object.entries(table as Record<string, unknown>)) {
				out.push({ name, version: String(version), kind, ecosystem: 'npm' });
			}
		}
	}
	return out;
}

/** The names a package.json declares as workspaces globs, or an empty list. */
export function workspaceGlobs(content: string): string[] {
	try {
		const parsed = JSON.parse(content) as { workspaces?: unknown };
		const value = parsed.workspaces;
		if (Array.isArray(value)) {
			return value.filter((item): item is string => typeof item === 'string');
		}
		if (value && typeof value === 'object' && Array.isArray((value as { packages?: unknown }).packages)) {
			return ((value as { packages: unknown[] }).packages).filter((item): item is string => typeof item === 'string');
		}
	} catch {
		// not JSON
	}
	return [];
}

/** A workspace package's own name and entry file, when it declares them. */
export function packageIdentity(content: string): { name: string; entry: string } | undefined {
	try {
		const parsed = JSON.parse(content) as { name?: unknown; source?: unknown; module?: unknown; main?: unknown; types?: unknown };
		if (typeof parsed.name !== 'string' || !parsed.name) {
			return undefined;
		}
		const entry = [parsed.source, parsed.module, parsed.main, parsed.types].find((item): item is string => typeof item === 'string' && item.length > 0) ?? '';
		return { name: parsed.name, entry };
	} catch {
		return undefined;
	}
}

function requirementLine(line: string, kind: string): ExtractedPackage | undefined {
	const text = line.replace(/#.*$/, '').trim();
	if (!text || text.startsWith('-') || text.startsWith('git+') || text.startsWith('http')) {
		return undefined;
	}
	const match = /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*((?:[<>=!~]=?|===)?[^;\s]*)/.exec(text);
	if (!match) {
		return undefined;
	}
	return { name: match[1], version: match[2] ?? '', kind, ecosystem: 'pypi' };
}

function fromRequirements(content: string, kind: string): ExtractedPackage[] {
	return content.split('\n').map(line => requirementLine(line, kind)).filter((item): item is ExtractedPackage => item !== undefined);
}

function fromPyproject(content: string): ExtractedPackage[] {
	const out: ExtractedPackage[] = [];
	const section = (name: string) => {
		const match = new RegExp(`^\\[${name.replace(/[.[\]]/g, '\\$&')}\\]\\s*$([\\s\\S]*?)(?=^\\[|$(?![\\s\\S]))`, 'm').exec(content);
		return match?.[1] ?? '';
	};
	// PEP 621: dependencies = ["a>=1", "b"] and optional-dependencies tables.
	const deps = /^dependencies\s*=\s*\[([\s\S]*?)\]/m.exec(section('project'));
	for (const item of deps?.[1].matchAll(/["']([^"']+)["']/g) ?? []) {
		const entry = requirementLine(item[1], 'runtime');
		if (entry) {
			out.push(entry);
		}
	}
	for (const item of section('project.optional-dependencies').matchAll(/["']([^"']+)["']/g)) {
		const entry = requirementLine(item[1], 'optional');
		if (entry) {
			out.push(entry);
		}
	}
	// Poetry: name = "^1.0" or name = { version = "^1.0" }.
	for (const [header, kind] of [['tool.poetry.dependencies', 'runtime'], ['tool.poetry.group.dev.dependencies', 'dev'], ['tool.poetry.dev-dependencies', 'dev']] as const) {
		for (const line of section(header).split('\n')) {
			const match = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*=\s*(?:"([^"]*)"|\{[^}]*version\s*=\s*"([^"]*)")/.exec(line.trim());
			if (match && match[1].toLowerCase() !== 'python') {
				out.push({ name: match[1], version: match[2] ?? match[3] ?? '', kind, ecosystem: 'pypi' });
			}
		}
	}
	return out;
}

function fromGoMod(content: string): ExtractedPackage[] {
	const out: ExtractedPackage[] = [];
	let inBlock = false;
	for (const raw of content.split('\n')) {
		const line = raw.replace(/\/\/.*$/, '').trim();
		if (line.startsWith('require (')) {
			inBlock = true;
			continue;
		}
		if (inBlock && line === ')') {
			inBlock = false;
			continue;
		}
		const single = /^require\s+(\S+)\s+(\S+)/.exec(line);
		const entry = single ?? (inBlock ? /^(\S+)\s+(\S+)/.exec(line) : null);
		if (entry) {
			out.push({ name: entry[1], version: entry[2], kind: 'runtime', ecosystem: 'go' });
		}
	}
	return out;
}

function fromCargo(content: string): ExtractedPackage[] {
	const out: ExtractedPackage[] = [];
	let kind = '';
	for (const raw of content.split('\n')) {
		const line = raw.trim();
		const header = /^\[(.+)\]$/.exec(line);
		if (header) {
			const name = header[1];
			kind = name === 'dependencies' || name.endsWith('.dependencies') && !name.includes('dev') && !name.includes('build')
				? 'runtime'
				: name === 'dev-dependencies' || name.endsWith('.dev-dependencies') ? 'dev' : '';
			continue;
		}
		if (!kind) {
			continue;
		}
		const match = /^([A-Za-z0-9_-]+)\s*=\s*(?:"([^"]*)"|\{[^}]*version\s*=\s*"([^"]*)")/.exec(line);
		if (match) {
			out.push({ name: match[1], version: match[2] ?? match[3] ?? '', kind, ecosystem: 'cargo' });
		}
	}
	return out;
}

function fromPom(content: string): ExtractedPackage[] {
	const out: ExtractedPackage[] = [];
	for (const match of content.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
		const body = match[1];
		const group = /<groupId>([^<]+)<\/groupId>/.exec(body)?.[1]?.trim();
		const artifact = /<artifactId>([^<]+)<\/artifactId>/.exec(body)?.[1]?.trim();
		if (!group || !artifact) {
			continue;
		}
		const scope = /<scope>([^<]+)<\/scope>/.exec(body)?.[1]?.trim();
		out.push({
			name: `${group}:${artifact}`,
			version: /<version>([^<]+)<\/version>/.exec(body)?.[1]?.trim() ?? '',
			kind: scope === 'test' ? 'dev' : 'runtime',
			ecosystem: 'maven',
		});
	}
	return out;
}
