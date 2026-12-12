/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, LanguageModelToolInvocationOptions, LanguageModelToolInvocationPrepareOptions, LanguageModelToolResult, PreparedToolInvocation } from 'vscode';
import { ToolName } from '../../tools/common/toolNames';
import { ICopilotTool, ToolRegistry } from '../../tools/common/toolsRegistry';
import { postTeenvaFile, readWorkspaceFile, textResult, toolOff, workspaceRoot } from './support';

interface IOcrImageParams {
	path?: string;
}

class OcrImageTool implements ICopilotTool<IOcrImageParams> {
	public static readonly toolName: ToolName = 'ocr_image' as ToolName;
	public static readonly nonDeferred = true;

	prepareInvocation(_options: LanguageModelToolInvocationPrepareOptions<IOcrImageParams>, _token: CancellationToken): PreparedToolInvocation {
		return { invocationMessage: 'Reading text from the image' };
	}

	async invoke(options: LanguageModelToolInvocationOptions<IOcrImageParams>, _token: CancellationToken): Promise<LanguageModelToolResult> {
		const off = toolOff('ocr_image');
		if (off) {
			return off;
		}
		const root = workspaceRoot();
		if (!root) {
			return textResult('Open a folder before using ocr_image.');
		}
		const loaded = await readWorkspaceFile(root, String(options.input.path ?? ''));
		if ('error' in loaded) {
			return textResult(loaded.error);
		}
		const response = await postTeenvaFile(options, '/agent-tools/ocr', loaded);
		if (!response.ok) {
			return textResult(response.error);
		}
		return textResult(response.text || '(no text)');
	}
}

ToolRegistry.registerTool(OcrImageTool);
