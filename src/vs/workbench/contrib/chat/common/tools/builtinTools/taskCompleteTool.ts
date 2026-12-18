/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IMarkerService, MarkerSeverity } from '../../../../../../platform/markers/common/markers.js';
import { IChatService } from '../../chatService/chatService.js';
import { IChatEditingService } from '../../editing/chatEditingService.js';
import { IChatTodoListService } from '../chatTodoListService.js';
import { IPreparedToolInvocation, IToolData, IToolImpl, IToolInvocation, IToolInvocationPreparationContext, IToolResult, ToolDataSource, ToolInvocationPresentation, ToolProgress, CountTokensCallback } from '../languageModelToolsService.js';

interface TaskCompleteGateFile {
	uri: string;
	path: string;
}

interface TaskCompleteGateInput {
	requestSeen?: boolean;
	modeName?: string;
	prompt?: string;
	touchedFiles?: TaskCompleteGateFile[];
	diagnostics?: Array<{ path: string; message: string }>;
	/** Turn id, so the gate shows each one-time nudge once per turn. */
	requestId?: string;
	/** Chat session id for the knowledge finish checklist ledger. */
	sessionId?: string;
	/** The summary argument: the final answer, which the gate maps to the requirements checklist. */
	summary?: string;
	/** The assistant text of this turn so far. The gate looks for the requirements checklist in it. */
	assistantTexts?: string[];
	/** The session todo list, so the gate can warn about items still open. */
	todos?: Array<{ content: string; status: string }>;
}

interface TaskCompleteGateDecision {
	refusal?: string;
	unreachable?: string[];
	/** Advice-only text (the Teenva Knowledge checklist). Appended to the result and never a reason to refuse. */
	advice?: string;
}

export const TaskCompleteToolId = 'task_complete';

export const TaskCompleteToolData: IToolData = {
	id: TaskCompleteToolId,
	displayName: 'Task Complete',
	modelDescription:
		'Signal that the user\'s task is fully done. You MUST call this tool when your work is complete — ' +
		'whether you made code changes, answered a question, or completed any other kind of task. ' +
		'Provide a brief summary of what was accomplished. ' +
		'Do not restate the summary in your message text — it is shown to the user directly.\n\n' +
		'IMPORTANT: Before calling this tool, you MUST output a brief text message summarizing what was done. ' +
		'The task is not complete until both your summary message AND this tool call are present.\n\n' +
		'When to call:\n' +
		'- After answering the user\'s question or completing a conversational request\n' +
		'- After you have completed ALL requested changes\n' +
		'- After verifying results: tests pass, terminal commands succeeded, tool calls returned expected output\n\n' +
		'When NOT to call:\n' +
		'- If a terminal command failed or produced unexpected output\n' +
		'- If an MCP or external tool call returned an error\n' +
		'- If you encountered errors you have not resolved\n' +
		'- If there are remaining steps to complete\n' +
		'- If you have not verified your changes work',
	source: ToolDataSource.Internal,
	inputSchema: {
		type: 'object',
		properties: {
			summary: {
				type: 'string',
				description: 'Brief summary of what was accomplished. Omit for trivial interactions.',
			},
		},
	},
};

export class TaskCompleteTool implements IToolImpl {
	constructor(
		@IChatService private readonly chatService: IChatService,
		@IChatEditingService private readonly chatEditingService: IChatEditingService,
		@IMarkerService private readonly markerService: IMarkerService,
		@ICommandService private readonly commandService: ICommandService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IChatTodoListService private readonly chatTodoListService: IChatTodoListService,
	) { }

	async prepareToolInvocation(_context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation | undefined> {
		return {
			presentation: ToolInvocationPresentation.Hidden,
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		const params = invocation.parameters as { summary?: string };
		const summary = params?.summary ?? 'All done!';
		// Same switch as useCopilotAgentLoop() in copilotLoopSetting.ts. The command applies that flag again.
		if (this.configurationService.getValue<boolean>('teenva.agent.useCopilotLoop') !== true) {
			return {
				content: [{
					kind: 'text',
					value: summary,
				}],
			};
		}

		let decision: TaskCompleteGateDecision;
		try {
			const result = await this.commandService.executeCommand<TaskCompleteGateDecision | null>('teenva.ai.taskCompleteGate', { ...this.collectGateInput(invocation), summary: params?.summary });
			decision = result ?? { refusal: 'task_complete blocked: the finish gate could not be reached (teenva.ai.taskCompleteGate returned nothing)' };
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			decision = { refusal: `task_complete blocked: the finish gate could not be reached (${message})` };
		}
		const unreachable = (decision.unreachable ?? []).filter(item => item.length > 0);
		const notes = unreachable.length > 0 ? `Could not check: ${unreachable.join('; ')}.` : '';
		if (decision.refusal) {
			return {
				content: [{
					kind: 'text',
					value: notes ? `${decision.refusal}\n${notes}` : decision.refusal,
				}],
			};
		}
		const advice = typeof decision.advice === 'string' && decision.advice.length > 0 ? `\n\n${decision.advice}` : '';
		return {
			content: [{
				kind: 'text',
				value: `${notes ? `${summary}\n\n${notes}` : summary}${advice}`,
			}],
		};
	}

	private collectGateInput(invocation: IToolInvocation): TaskCompleteGateInput {
		const sessionResource = invocation.context?.sessionResource;
		if (!sessionResource) {
			return {};
		}
		const session = this.chatService.getSession(sessionResource);
		if (!session) {
			return {};
		}
		const requestId = invocation.context?.requestId ?? invocation.chatRequestId;
		const request = session.getRequests().find(candidate => candidate.id === requestId) ?? session.lastRequest;
		if (!request) {
			return {};
		}

		const files = new Map<string, TaskCompleteGateFile>();
		const add = (uri: URI | undefined) => {
			if (!uri) {
				return;
			}
			const key = uri.toString();
			if (!files.has(key)) {
				files.set(key, { uri: key, path: uri.scheme === 'file' ? uri.fsPath : uri.path });
			}
		};
		const editing = session.editingSession ?? this.chatEditingService.getEditingSession(sessionResource);
		if (editing) {
			try {
				for (const diff of editing.getDiffsForFilesInRequest(request.id).get()) {
					if (!diff.isDeleted) {
						add(diff.modifiedURI);
					}
				}
			} catch {
				// Response edit parts below are the other file list this tool can see.
			}
			for (const entry of editing.entries.get()) {
				if (entry.lastModifyingRequestId === request.id && !entry.isDeletion) {
					add(entry.modifiedURI);
				}
			}
		}
		for (const part of request.response?.entireResponse.value ?? []) {
			if (part.kind === 'textEditGroup' || part.kind === 'notebookEditGroup') {
				add(part.uri);
			} else if (part.kind === 'externalEdit' && part.editKind !== 'delete') {
				add(part.uri);
			} else if (part.kind === 'workspaceEdit') {
				for (const edit of part.edits) {
					add(edit.newResource);
				}
			}
		}

		const touchedFiles = [...files.values()];
		const diagnostics: Array<{ path: string; message: string }> = [];
		for (const file of touchedFiles) {
			for (const marker of this.markerService.read({ resource: URI.parse(file.uri), severities: MarkerSeverity.Error })) {
				diagnostics.push({ path: file.path, message: marker.message });
			}
		}
		return {
			requestSeen: true,
			modeName: request.modeInfo?.modeInstructions?.name,
			prompt: request.message.text,
			touchedFiles,
			diagnostics,
			requestId: request.id,
			sessionId: session.sessionId,
			assistantTexts: [request.response?.response.toString() ?? ''].filter(text => text.length > 0),
			todos: this.chatTodoListService.getTodos(sessionResource).map(todo => ({ content: todo.title, status: todo.status })),
		};
	}
}
