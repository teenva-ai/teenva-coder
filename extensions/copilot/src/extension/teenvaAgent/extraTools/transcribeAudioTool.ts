/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, LanguageModelToolInvocationOptions, LanguageModelToolInvocationPrepareOptions, LanguageModelToolResult, PreparedToolInvocation } from 'vscode';
import { ToolName } from '../../tools/common/toolNames';
import { ICopilotTool, ToolRegistry } from '../../tools/common/toolsRegistry';
import { postTeenvaFile, readWorkspaceFile, textResult, toolOff, workspaceRoot } from './support';

interface ITranscribeAudioParams {
	path?: string;
}

class TranscribeAudioTool implements ICopilotTool<ITranscribeAudioParams> {
	public static readonly toolName: ToolName = 'transcribe_audio' as ToolName;
	public static readonly nonDeferred = true;

	prepareInvocation(_options: LanguageModelToolInvocationPrepareOptions<ITranscribeAudioParams>, _token: CancellationToken): PreparedToolInvocation {
		return { invocationMessage: 'Transcribing audio' };
	}

	async invoke(options: LanguageModelToolInvocationOptions<ITranscribeAudioParams>, _token: CancellationToken): Promise<LanguageModelToolResult> {
		const off = toolOff('transcribe_audio');
		if (off) {
			return off;
		}
		const root = workspaceRoot();
		if (!root) {
			return textResult('Open a folder before using transcribe_audio.');
		}
		const loaded = await readWorkspaceFile(root, String(options.input.path ?? ''));
		if ('error' in loaded) {
			return textResult(loaded.error);
		}
		const response = await postTeenvaFile(options, '/audio/transcriptions', loaded);
		if (!response.ok) {
			return textResult(response.error);
		}
		return textResult(response.text || '(empty transcript)');
	}
}

ToolRegistry.registerTool(TranscribeAudioTool);
