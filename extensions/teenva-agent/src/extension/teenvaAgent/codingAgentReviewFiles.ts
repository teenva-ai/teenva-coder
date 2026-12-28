/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { DiskHost } from '../../../../../teenva-agent/src/disk-host.ts';
import { runReviewerTool } from '../../../../../teenva-agent/src/tools.ts';
import { unsavedText } from './codingAgentTurnDiff';

/** Files with keys and passwords. The example files next to them hold none. */
const PRIVATE_FILE = /^\.env(?!\.(?:example|sample|template)$)(?:\.|$)/i;

/** The workspace as the independent reviewer may see it: text with unsaved changes, without private, ignored and outside files. */
class ReviewHost extends DiskHost {
	private readonly hidden = new Map<string, Promise<boolean>>();

	constructor(root: string, private readonly isIgnored: ((file: string) => Promise<boolean>) | undefined) {
		super(root);
	}

	override async readFile(filePath: string): Promise<string> {
		const file = path.resolve(this.workspaceRoot, filePath);
		if (await this.isHidden(file)) {
			throw new Error('this file is private, ignored or outside the workspace');
		}
		return unsavedText(file) ?? super.readFile(file);
	}

	override async search(input: { query: string; glob?: string; path?: string }): Promise<string> {
		const lines: string[] = [];
		for (const line of (await super.search(input)).split('\n')) {
			const file = /^(.+?):\d+: /.exec(line)?.[1];
			if (!file || !await this.isHidden(path.resolve(this.workspaceRoot, file))) {
				lines.push(line);
			}
		}
		return lines.join('\n') || 'No matches.';
	}

	private isHidden(file: string): Promise<boolean> {
		let hidden = this.hidden.get(file);
		if (!hidden) {
			hidden = this.checkHidden(file);
			this.hidden.set(file, hidden);
		}
		return hidden;
	}

	private async checkHidden(file: string): Promise<boolean> {
		if (PRIVATE_FILE.test(path.basename(file))) {
			return true;
		}
		// A link inside the workspace can point outside it. A file that does not exist is reported by the read itself.
		const real = await realpath(file).catch(() => undefined);
		if (real !== undefined && (PRIVATE_FILE.test(path.basename(real)) || !real.startsWith(`${await realpath(this.workspaceRoot)}${path.sep}`))) {
			return true;
		}
		return await this.isIgnored?.(file) ?? false;
	}
}

/** Runs one tool call of the reviewer. `blockRead` returns the reason when a hook refuses the read. Never throws. */
export function reviewFileTool(root: string, isIgnored: ((file: string) => Promise<boolean>) | undefined, blockRead: (file: string) => Promise<string | undefined>): (name: string, args: string) => Promise<string> {
	const host = new ReviewHost(root, isIgnored);
	return async (name, args) => {
		let input: unknown;
		try {
			input = JSON.parse(args || '{}');
		} catch {
			return 'The arguments are not valid JSON.';
		}
		return runReviewerTool(name, input, {
			host,
			vision: false,
			hook: async event => {
				const reason = event.path ? await blockRead(event.path) : undefined;
				return { action: reason ? 'block' : 'allow', message: reason };
			},
		});
	};
}
