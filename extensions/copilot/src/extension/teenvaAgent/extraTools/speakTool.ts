/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CancellationToken, LanguageModelToolInvocationOptions, LanguageModelToolInvocationPrepareOptions, LanguageModelToolResult, PreparedToolInvocation } from 'vscode';
import { remoteText } from '../../../../../../teenva-agent/src/remote.ts';
import { ToolName } from '../../tools/common/toolNames';
import { ICopilotTool, ToolRegistry } from '../../tools/common/toolsRegistry';
import { blockedChatMode, postTeenvaSpeech, resolveWorkspaceFile, textResult, toolOff, workspaceRoot } from './support';

interface ISpeakParams {
	text?: string;
}

class SpeakTool implements ICopilotTool<ISpeakParams> {
	public static readonly toolName: ToolName = 'speak' as ToolName;
	public static readonly nonDeferred = true;

	prepareInvocation(_options: LanguageModelToolInvocationPrepareOptions<ISpeakParams>, _token: CancellationToken): PreparedToolInvocation {
		return { invocationMessage: 'Synthesizing speech' };
	}

	async invoke(options: LanguageModelToolInvocationOptions<ISpeakParams>, _token: CancellationToken): Promise<LanguageModelToolResult> {
		const off = toolOff('speak');
		if (off) {
			return off;
		}
		const blocked = blockedChatMode(options, 'speak');
		if (blocked) {
			return textResult(blocked);
		}
		const text = String(options.input.text ?? '').trim();
		if (!text) {
			return textResult('speak requires text');
		}
		const root = workspaceRoot();
		if (!root) {
			return textResult('Open a folder before using speak.');
		}
		const response = await postTeenvaSpeech(options, text);
		if ('error' in response) {
			return textResult(response.error);
		}
		const parsed = remoteText(response);
		if (!parsed.ok || response.status < 200 || response.status >= 300 || response.contentType.includes('json') || response.contentType.includes('text/')) {
			return textResult(parsed.ok ? `The server returned ${response.status}: ${response.text.slice(0, 500)}` : parsed.error);
		}
		const extension = response.contentType.includes('wav') ? 'wav' : 'mp3';
		const relative = `.teenva/audio/speech-${Date.now()}.${extension}`;
		const resolved = resolveWorkspaceFile(root, relative);
		if (typeof resolved !== 'string') {
			return textResult(resolved.error);
		}
		await mkdir(path.dirname(resolved), { recursive: true });
		await writeFile(resolved, response.bytes);
		return textResult(`Wrote ${relative} (${response.bytes.byteLength} bytes).`);
	}
}

ToolRegistry.registerTool(SpeakTool);
