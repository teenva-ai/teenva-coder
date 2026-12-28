import { access } from 'node:fs/promises';
import path from 'node:path';
import type { TeenvaHost } from './types.ts';

/** `npx tsc` as a command of its own, also after `&&`, in `$(...)` and in `bash -c "..."`. Not inside other text. */
const NPX_TSC = /(?:^|[;&|(\n]|\s-c\s+["'])\s*(?:\w+=\S*\s+)*(?:npx|bunx|npm\s+exec)\s+((?:-\S+\s+)*)tsc(?:@[^\s;&|)"']+)?(?=$|[\s;&|)"'])/g;
/** Never downloads, or names the right package. */
const SAFE_FLAG = /(?:^|\s)(?:--no-install|--no|--package\S*|-p)(?=\s|$)/;
const CD = /(?:^|[;&|(\n])\s*cd\s+("[^"]*"|'[^']*'|[^\s;&|)]+)/g;

export const NPX_TSC_BLOCKED = 'Not run: TypeScript is not installed in this project, so `npx tsc` would download an unrelated package that is also called tsc. Do not install anything to get around this. Use another check of the project, or say in your answer that the types were not checked because TypeScript is not installed.';

/** Why `npx tsc` must not run here, or undefined. The compiler is looked for from the folder of the command upwards. */
export async function npxTscBlockReason(command: string, cwd: string, exists: (file: string) => Promise<boolean>): Promise<string | undefined> {
	for (const match of command.matchAll(NPX_TSC)) {
		if (SAFE_FLAG.test(match[1]!)) {
			continue;
		}
		let dir = cwd;
		let known = true;
		for (const cd of command.slice(0, match.index).matchAll(CD)) {
			const target = cd[1]!.replace(/^["']|["']$/g, '');
			known = known && !/^[~-]|[$`*?]/.test(target);
			dir = path.resolve(dir, target);
		}
		if (known && !await compilerInstalled(dir, exists)) {
			return NPX_TSC_BLOCKED;
		}
	}
	return undefined;
}

/** A host only sees files inside the workspace. In a monorepo the packages can be installed in a folder above it. */
export async function onDisk(host: TeenvaHost, file: string): Promise<boolean> {
	return await host.fileExists(file) || access(file).then(() => true, () => false);
}

async function compilerInstalled(start: string, exists: (file: string) => Promise<boolean>): Promise<boolean> {
	for (let dir = start; ; dir = path.dirname(dir)) {
		if (await exists(path.join(dir, 'node_modules', '.bin', 'tsc'))) {
			return true;
		}
		if (dir === path.dirname(dir)) {
			return false;
		}
	}
}
