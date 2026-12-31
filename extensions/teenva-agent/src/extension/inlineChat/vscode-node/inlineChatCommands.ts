/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { trimCommonLeadingWhitespace } from '../../../util/common/strings';
import { IConfigurationService } from '../../../platform/configuration/common/configurationService';
import { TextDocumentSnapshot } from '../../../platform/editing/common/textDocumentSnapshot';
import { IIgnoreService } from '../../../platform/ignore/common/ignoreService';
import { IParserService } from '../../../platform/parser/node/parserService';
import { IScopeSelector } from '../../../platform/scopeSelection/common/scopeSelection';
import { ITabsAndEditorsService } from '../../../platform/tabs/common/tabsAndEditorsService';
import { createFencedCodeBlock } from '../../../util/common/markdown';
import { coalesce } from '../../../util/vs/base/common/arrays';
import { CancellationError, onBugIndicatingError } from '../../../util/vs/base/common/errors';
import { DisposableStore, IDisposable } from '../../../util/vs/base/common/lifecycle';
import * as path from '../../../util/vs/base/common/path';
import { URI } from '../../../util/vs/base/common/uri';
import { IInstantiationService, ServicesAccessor } from '../../../util/vs/platform/instantiation/common/instantiation';
import { Intent } from '../../common/constants';
import { explainIntentPromptSnippet } from '../../intents/node/explainIntent';
import { CurrentSelection } from '../../prompts/node/panel/currentSelection';
import { SymbolAtCursor } from '../../prompts/node/panel/symbolAtCursor';
import { QuickFixesProvider, RefactorsProvider } from './inlineChatCodeActions';
import { NotebookExectionStatusBarItemProvider } from './inlineChatNotebookActions';

export function registerInlineChatCommands(accessor: ServicesAccessor): IDisposable {
	const instaService = accessor.get(IInstantiationService);
	const tabsAndEditorsService = accessor.get(ITabsAndEditorsService);
	const scopeSelector = accessor.get(IScopeSelector);
	const ignoreService = accessor.get(IIgnoreService);
	const configurationService = accessor.get(IConfigurationService);
	const parserService = accessor.get(IParserService);

	const disposables = new DisposableStore();
	const doExplain = async (arg0: any, fromPalette?: true) => {
		let message = `/${Intent.Explain} `;
		let selectedText;
		let activeDocumentUri;
		let explainingDiagnostics = false;
		if (typeof arg0 === 'string' && arg0) {
			message = arg0;
		} else {
			// First see whether we are explaining diagnostics
			const emptySelection = CurrentSelection.getCurrentSelection(tabsAndEditorsService, true);
			if (emptySelection) {
				const severeDiagnostics = vscode.languages.getDiagnostics(emptySelection.activeDocument.uri);
				const diagnosticsInSelection = severeDiagnostics.filter(d => !!d.range.intersection(emptySelection.range));
				const filteredDiagnostics = QuickFixesProvider.getWarningOrErrorDiagnostics(diagnosticsInSelection);
				if (filteredDiagnostics.length) {
					message += QuickFixesProvider.getDiagnosticsAsText(severeDiagnostics);
					explainingDiagnostics = true;
				}
			}

			const selection = CurrentSelection.getCurrentSelection(tabsAndEditorsService);
			if (!explainingDiagnostics && selection) {
				message += explainIntentPromptSnippet;
				selectedText = formatSelection({ languageId: selection.languageId, selectedText: selection.selectedText });
				activeDocumentUri = selection.activeDocument.uri;
			}

			if (!explainingDiagnostics && emptySelection && fromPalette) {
				// Scope selection may further refine the active selection if it was ambiguous
				try {
					const selectedScope = await SymbolAtCursor.getSelectedScope(
						ignoreService,
						configurationService,
						tabsAndEditorsService,
						scopeSelector,
						parserService,
						{ document: TextDocumentSnapshot.create(emptySelection.activeDocument), selection: emptySelection.range });
					if (selectedScope && selectedScope.symbolAtCursorState && selectedScope.symbolAtCursorState.codeAtCursor) {
						message += explainIntentPromptSnippet;
						const languageId = selectedScope.symbolAtCursorState.document.languageId ?? '';
						selectedText = formatSelection({ languageId, selectedText: selectedScope.symbolAtCursorState.codeAtCursor });
						activeDocumentUri = emptySelection.activeDocument.uri;
					}
				} catch (ex) {
					if (ex instanceof CancellationError) {
						// If the user invoked Explain This from the palette and chooses not to select a scope, we should not submit the question to chat
						return;
					}
					onBugIndicatingError(ex);
				}
			}
		}
		if (activeDocumentUri && selectedText && !await ignoreService.isCopilotIgnored(activeDocumentUri)) {
			message += selectedText;
		}
		vscode.commands.executeCommand('workbench.action.chat.open', { query: message });
	};
	const doGenerate = () => {
		return vscode.commands.executeCommand('vscode.editorChat.start', { message: '/generate ' });
	};
	const doFix = () => {
		const activeDocument = vscode.window.activeTextEditor;
		if (!activeDocument) {
			return;
		}
		const activeSelection = activeDocument.selection;
		const diagnostics = vscode.languages.getDiagnostics(activeDocument.document.uri).filter(diagnostic => {
			return !!activeSelection.intersection(diagnostic.range);
		}).map(d => d.message).join(', ');
		return vscode.commands.executeCommand('vscode.editorChat.start', { message: `/${Intent.Fix} ${diagnostics}`, autoSend: true, initialRange: vscode.window.activeTextEditor?.selection });
	};

	const doGenerateAltText = async (arg: unknown) => {
		if (arg && typeof arg === 'object' && 'isUrl' in arg && 'resolvedImagePath' in arg && typeof arg.resolvedImagePath === 'string' && 'type' in arg) {
			const baseQuery = 'Create an alt text description that is helpful for screen readers and people who are blind or have visual impairment. Never start alt text with "Image of..." or "Picture of...". Please clearly identify the primary subject or subjects of the image. Describe what the subject is doing, if applicable. Please add a short description of the wider environment. If there is text in the image please transcribe and include it. Please describe the emotional tone of the image, if applicable. Do not use single or double quotes in the alt text.';
			const fullQuery = arg.type === 'generate' ? baseQuery : `Refine the existing alt text for clarity and usefulness for screen readers. ${baseQuery}`;

			const uri = arg.isUrl ? URI.parse(arg.resolvedImagePath) : URI.file(arg.resolvedImagePath);
			return vscode.commands.executeCommand('vscode.editorChat.start', { message: fullQuery, attachments: [uri], autoSend: true, initialRange: vscode.window.activeTextEditor?.selection });
		}
	};

	// register commands
	disposables.add(vscode.commands.registerCommand('teenva.agent.chat.explain', doExplain));
	disposables.add(vscode.commands.registerCommand('teenva.agent.chat.explain.palette', () => doExplain(undefined, true)));
	disposables.add(vscode.commands.registerCommand('teenva.agent.chat.generate', doGenerate));
	disposables.add(vscode.commands.registerCommand('teenva.agent.chat.fix', doFix));
	disposables.add(vscode.commands.registerCommand('teenva.agent.chat.generateAltText', doGenerateAltText));
	// register code actions
	disposables.add(vscode.languages.registerCodeActionsProvider('*', instaService.createInstance(QuickFixesProvider), {
		providedCodeActionKinds: QuickFixesProvider.providedCodeActionKinds,
	}));
	disposables.add(vscode.languages.registerCodeActionsProvider('*', instaService.createInstance(RefactorsProvider), {
		providedCodeActionKinds: RefactorsProvider.providedCodeActionKinds,
	}));
	disposables.add(vscode.notebooks.registerNotebookCellStatusBarItemProvider(
		'jupyter-notebook',
		instaService.createInstance(NotebookExectionStatusBarItemProvider)
	));

	return disposables;
}

function formatSelection(selection: {
	languageId: string;
	selectedText: string;
	fileName?: string;
}): string {
	const fileContext = selection.fileName ? `From the file: ${path.basename(selection.fileName)}\n` : '';
	const { trimmedLines } = trimCommonLeadingWhitespace(selection.selectedText.split(/\r?\n/g));
	return `\n\n${fileContext}${createFencedCodeBlock(selection.languageId, coalesce(trimmedLines).join('\n'))}\n\n`;
}
