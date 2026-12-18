/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

interface IToolDeclaration {
	name: string;
	modelDescription: string;
	inputSchema: { properties: Record<string, { enum?: string[]; type: string }>; required?: string[] };
}

function repoIntel(): IToolDeclaration {
	const manifest = JSON.parse(readFileSync(path.join(__dirname, '../../../package.json'), 'utf8')) as { contributes: { languageModelTools: IToolDeclaration[] } };
	const tool = manifest.contributes.languageModelTools.find(item => item.name === 'repo_intel');
	if (!tool) {
		throw new Error('repo_intel is not declared in package.json');
	}
	return tool;
}

describe('repo_intel declaration', () => {
	it('offers the static-analysis kinds and tells the model what each one does', () => {
		const tool = repoIntel();
		const kinds = tool.inputSchema.properties.kind.enum ?? [];
		for (const kind of ['quality', 'docs_sync', 'refactor']) {
			expect(kinds).toContain(kind);
			expect(tool.modelDescription).toContain(`"${kind}"`);
		}
		expect(tool.inputSchema.properties.paths.type).toBe('array');
		expect(tool.inputSchema.required).toEqual(['kind']);
	});

	it('keeps the kinds the tool already had', () => {
		const kinds = repoIntel().inputSchema.properties.kind.enum ?? [];
		for (const kind of ['architecture', 'endpoints', 'schema', 'packages', 'env', 'sqlite', 'database']) {
			expect(kinds).toContain(kind);
		}
	});
});
