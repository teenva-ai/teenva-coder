/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, LanguageModelToolInvocationOptions, LanguageModelToolInvocationPrepareOptions, LanguageModelToolResult, PreparedToolInvocation } from 'vscode';
import { ToolName } from '../../tools/common/toolNames';
import { ICopilotTool, ToolRegistry } from '../../tools/common/toolsRegistry';
import { postTeenvaJson, textResult, toolOff } from './support';

interface IWebSearchParams {
	query?: string;
	count?: number;
}

class WebSearchTool implements ICopilotTool<IWebSearchParams> {
	public static readonly toolName: ToolName = 'web_search' as ToolName;
	public static readonly nonDeferred = true;

	prepareInvocation(options: LanguageModelToolInvocationPrepareOptions<IWebSearchParams>, _token: CancellationToken): PreparedToolInvocation {
		const query = options.input.query?.trim();
		return { invocationMessage: query ? `Searching the web for ${query}` : 'Searching the web' };
	}

	async invoke(options: LanguageModelToolInvocationOptions<IWebSearchParams>, _token: CancellationToken): Promise<LanguageModelToolResult> {
		const off = toolOff('web_search');
		if (off) {
			return off;
		}
		const query = String(options.input.query ?? '').trim();
		if (!query) {
			return textResult('web_search requires a query');
		}
		const count = Number(options.input.count);
		const response = await postTeenvaJson(options, '/agent-tools/search', {
			query,
			...(Number.isInteger(count) && count > 0 ? { count } : {}),
		});
		if (!response.ok) {
			return textResult(response.error);
		}
		return textResult(response.text || '(no results)');
	}
}

ToolRegistry.registerTool(WebSearchTool);
