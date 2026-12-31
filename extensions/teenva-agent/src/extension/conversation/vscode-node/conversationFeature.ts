/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import * as vscode from 'vscode';
import { IAuthenticationService } from '../../../platform/authentication/common/authentication';
import { IChatAgentService, terminalAgentName } from '../../../platform/chat/common/chatAgents';
import { IConversationOptions } from '../../../platform/chat/common/conversationOptions';
import { ConfigKey, IConfigurationService } from '../../../platform/configuration/common/configurationService';
import { DevContainerConfigGeneratorArguments, IDevContainerConfigurationService } from '../../../platform/devcontainer/common/devContainerConfigurationService';
import { IVSCodeExtensionContext } from '../../../platform/extContext/common/extensionContext';
import { IGitCommitMessageService } from '../../../platform/git/common/gitCommitMessageService';
import { ILogService } from '../../../platform/log/common/logService';
import { ITelemetryService } from '../../../platform/telemetry/common/telemetry';
import { buildGitCommitCommand } from '../../../platform/terminal/common/shellQuoting';
import { ChatExtGlobalPerfMark, markChatExtGlobal } from '../../../util/common/performance';
import { isUri } from '../../../util/common/types';
import { DeferredPromise } from '../../../util/vs/base/common/async';
import { CancellationToken } from '../../../util/vs/base/common/cancellation';
import { DisposableStore, IDisposable, combinedDisposable } from '../../../util/vs/base/common/lifecycle';
import { URI } from '../../../util/vs/base/common/uri';
import { IInstantiationService } from '../../../util/vs/platform/instantiation/common/instantiation';
import { ContributionCollection, IExtensionContribution } from '../../common/contributions';
import { vscodeNodeChatContributions } from '../../extension/vscode-node/contributions';
import { IMergeConflictService } from '../../git/common/mergeConflictService';
import { registerInlineChatCommands } from '../../inlineChat/vscode-node/inlineChatCommands';
import { FindInFilesArgs } from '../../intents/node/searchIntent';
import { TerminalExplainIntent } from '../../intents/node/terminalExplainIntent';
import { ILinkifyService } from '../../linkify/common/linkifyService';
import { registerLinkCommands } from '../../linkify/vscode-node/commands';
import { InlineCodeSymbolLinkifier } from '../../linkify/vscode-node/inlineCodeSymbolLinkifier';
import { NotebookCellLinkifier } from '../../linkify/vscode-node/notebookCellLinkifier';
import { SymbolLinkifier } from '../../linkify/vscode-node/symbolLinkifier';
import { GitHubPullRequestProviders } from '../node/githubPullRequestProviders';
import { generateTerminalFixes, setLastCommandMatchResult } from './terminalFixGenerator';

/**
 * Class that checks if users are allowed to use the conversation feature,
 * and registers the relevant providers if they are.
 */
export class ConversationFeature implements IExtensionContribution {
	/** Disposables that exist for the lifetime of this object */
	private readonly _disposables = new DisposableStore();
	/** Disposables that are cleared whenever feature enablement is toggled */
	private readonly _activatedDisposables = new DisposableStore();
	/** For the conversation features to be enabled, the proxy needs to return a token with k/v pair: chat=1 */
	public _enabled;
	/** The feature is marked as active the first time it is enabled. */
	private _activated;

	readonly id = 'conversationFeature';
	readonly activationBlocker?: Promise<void>;

	constructor(
		@IInstantiationService private instantiationService: IInstantiationService,
		@ILogService private readonly logService: ILogService,
		@IConfigurationService private configurationService: IConfigurationService,
		@IConversationOptions private conversationOptions: IConversationOptions,
		@IChatAgentService private chatAgentService: IChatAgentService,
		@ITelemetryService private telemetryService: ITelemetryService,
		@IAuthenticationService authenticationService: IAuthenticationService,
		@IDevContainerConfigurationService private readonly devContainerConfigurationService: IDevContainerConfigurationService,
		@IGitCommitMessageService private readonly gitCommitMessageService: IGitCommitMessageService,
		@IMergeConflictService private readonly mergeConflictService: IMergeConflictService,
		@ILinkifyService private readonly linkifyService: ILinkifyService,
		@IVSCodeExtensionContext private readonly extensionContext: IVSCodeExtensionContext,
	) {
		this._enabled = false;
		this._activated = false;

		const activationBlockerDeferred = new DeferredPromise<void>();
		this.activationBlocker = activationBlockerDeferred.p;

		// Activation and chat enablement can be driven by either a Copilot token OR the presence of a BYOK model.
		let hasByokModels = false;
		const reevaluate = () => {
			const hasToken = !!authenticationService.copilotToken;
			const shouldActivate = hasToken || hasByokModels;
			if (hasToken) {
				this.logService.info(`Teenva AI token sku: ${authenticationService.copilotToken?.sku ?? ''}`);
			}
			this.enabled = shouldActivate;
			this.activated = shouldActivate;
			if (shouldActivate && !activationBlockerDeferred.isSettled) {
				if (hasToken) {
					markChatExtGlobal(ChatExtGlobalPerfMark.DidWaitForCopilotToken);
				}
				activationBlockerDeferred.complete();
			}
		};

		if (authenticationService.copilotToken) {
			this.logService.info(`ConversationFeature: Teenva AI token already available`);
		} else {
			markChatExtGlobal(ChatExtGlobalPerfMark.WillWaitForCopilotToken);
			this.logService.info(`ConversationFeature: Waiting for Teenva AI token or BYOK model to activate conversation feature`);
		}

		const refreshHasByokModels = async () => {
			try {
				const models = await vscode.lm.selectChatModels({});
				const value = models.some(m => m.vendor !== 'copilot');
				if (value !== hasByokModels) {
					hasByokModels = value;
					this.logService.info(`ConversationFeature: BYOK models ${value ? 'available' : 'unavailable'}`);
					reevaluate();
				}
			} catch (e) {
				this.logService.warn(`ConversationFeature: failed to query language models: ${e}`);
			}
		};
		void refreshHasByokModels();
		this._disposables.add(vscode.lm.onDidChangeChatModels(() => void refreshHasByokModels()));

		// Re-evaluate enablement whenever the Copilot token changes (including routine refreshes),
		// since reevaluate() checks `copilotToken` to decide whether to enable/activate.
		this._disposables.add(authenticationService.onDidCopilotTokenChange(() => {
			reevaluate();
		}));

		// Always unblock activation when the identity settles; chat enablement is driven by `reevaluate` independently.
		// Without this, BYOK-only sessions can deadlock (the BYOK query needs this extension fully activated,
		// while activation waits for the BYOK query to set `hasByokModels`).
		const unblockActivation = () => {
			reevaluate();
			if (!activationBlockerDeferred.isSettled) {
				activationBlockerDeferred.complete();
			}
		};
		this._disposables.add(authenticationService.onDidAuthenticationChange(unblockActivation));

		// A signed-out startup has no identity change, so also unblock once the first token request settles.
		void authenticationService.getCopilotToken().then(undefined, () => { }).then(() => {
			if (!this._disposables.isDisposed) {
				unblockActivation();
			}
		});

		reevaluate();
	}

	get enabled() {
		return this._enabled;
	}

	set enabled(value: boolean) {
		if (value && !this.activated) {
			this.activated = true;
		}
		this._enabled = value;

		// Set context value that is used to show/hide th sidebar icon
		vscode.commands.executeCommand('setContext', 'teenva.agent.interactiveSession.disabled', !value);
	}

	get activated() {
		return this._activated;
	}

	set activated(value: boolean) {
		if (this._activated === value) {
			return;
		}
		this._activated = value;

		if (!value) {
			this.logService.info('ConversationFeature: Deactivating contributions');
			this._activatedDisposables.clear();
		} else {
			this.logService.info('ConversationFeature: Activating contributions');
			const options: IConversationOptions = this.conversationOptions;

			this._activatedDisposables.add(this.registerCommands(options));
			this._activatedDisposables.add(this.registerParticipants(options));
			this._activatedDisposables.add(this.instantiationService.createInstance(ContributionCollection, vscodeNodeChatContributions));
		}
	}

	dispose(): void {
		this._activated = false;
		this._activatedDisposables.dispose();
		this._disposables?.dispose();
	}

	public [Symbol.dispose]() { this.dispose(); }

	private registerParticipants(options: IConversationOptions): IDisposable {
		return this.chatAgentService.register(options);
	}

	private registerCommands(options: IConversationOptions): IDisposable {
		const disposables = new DisposableStore();

		[
			vscode.commands.registerCommand('teenva.agent.interactiveSession.feedback', () => vscode.commands.executeCommand('teenva.agent.report', 'Teenva AI chat feedback')),
			vscode.commands.registerCommand('teenva.agent.chat.compact', () => vscode.commands.executeCommand('workbench.action.chat.open', { query: '/compact', preserveInput: true })),
			vscode.commands.registerCommand('teenva.agent.terminal.explainTerminalLastCommand', async () => this.triggerTerminalChat({ query: `/${TerminalExplainIntent.intentName} #terminalLastCommand` })),
			vscode.commands.registerCommand('teenva.agent.terminal.fixTerminalLastCommand', async () => generateTerminalFixes(this.instantiationService)),
			vscode.commands.registerCommand('teenva.agent.terminal.generateCommitMessage', async () => {
				const workspaceFolders = vscode.workspace.workspaceFolders;

				if (!workspaceFolders?.length) {
					return;
				}
				const uri = workspaceFolders.length === 1 ? workspaceFolders[0].uri : await vscode.window.showWorkspaceFolderPick().then(folder => folder?.uri);
				if (!uri) {
					return;
				}

				const repository = await this.gitCommitMessageService.getRepository(uri);
				if (!repository) {
					return;
				}

				const commitMessage = await this.gitCommitMessageService.generateCommitMessage(repository, CancellationToken.None);
				const terminal = vscode.window.activeTerminal;
				if (commitMessage && terminal) {
					const command = buildGitCommitCommand(commitMessage, terminal.state.shell);
					if (command) {
						terminal.sendText(command, false);
					}
				}
			}),
			vscode.commands.registerCommand('teenva.agent.git.generateCommitMessage', async (rootUri: vscode.Uri | undefined, _: unknown, cancellationToken: vscode.CancellationToken | undefined) => {
				const repository = await this.gitCommitMessageService.getRepository(rootUri);
				if (!repository) {
					return;
				}

				const commitMessage = await this.gitCommitMessageService.generateCommitMessage(repository, cancellationToken);
				if (commitMessage) {
					repository.inputBox.value = commitMessage;
				}
			}),
			vscode.commands.registerCommand('teenva.agent.git.resolveMergeConflicts', async (...resourceStates: (vscode.Uri | vscode.SourceControlResourceState)[]) => {
				const resources = resourceStates.filter(r => !!r).map(r => isUri(r) ? r : r.resourceUri);
				await this.mergeConflictService.resolveMergeConflicts(resources, undefined);
			}),
			vscode.commands.registerCommand('teenva.agent.devcontainer.generateDevContainerConfig', async (args: DevContainerConfigGeneratorArguments, cancellationToken?: vscode.CancellationToken) => {
				if (cancellationToken) {
					return this.devContainerConfigurationService.generateConfiguration(args, cancellationToken);
				}

				const tokenSource = new vscode.CancellationTokenSource();
				try {
					return this.devContainerConfigurationService.generateConfiguration(args, tokenSource.token);
				} finally {
					tokenSource.dispose();
				}
			}),
			vscode.commands.registerCommand('teenva.agent.chat.openUserPreferences', async () => {
				const uri = URI.joinPath(this.extensionContext.globalStorageUri, 'copilotUserPreferences.md');
				return vscode.commands.executeCommand('vscode.open', uri);
			}),
			registerLinkCommands(this.telemetryService),
			this.linkifyService.registerGlobalLinkifier({
				create: () => this.instantiationService.createInstance(InlineCodeSymbolLinkifier)
			}),
			this.linkifyService.registerGlobalLinkifier({
				create: () => this.instantiationService.createInstance(SymbolLinkifier)
			}),
			this.linkifyService.registerGlobalLinkifier({
				create: () => disposables.add(this.instantiationService.createInstance(NotebookCellLinkifier))
			}),
			this.instantiationService.invokeFunction(registerInlineChatCommands),
			this.registerTerminalQuickFixProviders(),
			registerGitHubPullRequestTitleAndDescriptionProvider(this.instantiationService),
			registerSearchIntentCommand(),
		].forEach(d => disposables.add(d));
		return disposables;
	}

	private async triggerTerminalChat(options: { query: string; isPartialQuery?: boolean }) {
		const chatLocation = this.configurationService.getConfig(ConfigKey.TerminalChatLocation);
		let commandId: string;
		switch (chatLocation) {
			case 'quickChat':
				commandId = 'workbench.action.quickchat.toggle';
				options.query = `@${terminalAgentName} ` + options.query;
				break;
			case 'terminal':
				commandId = 'workbench.action.terminal.chat.start';
				// HACK: Currently @terminal is hardcoded in core
				break;
			case 'chatView':
			default:
				commandId = 'workbench.action.chat.open';
				options.query = `@${terminalAgentName} ` + options.query;
				break;
		}
		await vscode.commands.executeCommand(commandId, options);
	}

	private registerTerminalQuickFixProviders() {
		const isEnabled = () => this.enabled;
		return combinedDisposable(
			vscode.window.registerTerminalQuickFixProvider('agent-chat.fixWithTeenva', {
				provideTerminalQuickFixes(commandMatchResult, token) {
					if (!isEnabled() || commandMatchResult.commandLine.endsWith('^C')) {
						return [];
					}
					setLastCommandMatchResult(commandMatchResult);
					return [
						{
							command: 'teenva.agent.terminal.fixTerminalLastCommand',
							title: vscode.l10n.t('Fix using Teenva AI')
						},
						{
							command: 'teenva.agent.terminal.explainTerminalLastCommand',
							title: vscode.l10n.t('Explain using Teenva AI')
						}
					];
				}
			}),
			vscode.window.registerTerminalQuickFixProvider('agent-chat.generateCommitMessage', {
				provideTerminalQuickFixes: (commandMatchResult, token) => {
					return this.enabled ? [{
						command: 'teenva.agent.terminal.generateCommitMessage',
						title: vscode.l10n.t('Generate Commit Message')
					}] : [];
				},
			})
		);
	}
}

function registerSearchIntentCommand(): IDisposable {
	return vscode.commands.registerCommand('teenva.agent.executeSearch', async (arg: FindInFilesArgs) => {
		const show = arg.filesToExclude.length > 0 || arg.filesToInclude.length > 0;
		vscode.commands.executeCommand('workbench.view.search.focus').then(() =>
			vscode.commands.executeCommand('workbench.action.search.toggleQueryDetails', { show })
		);
		vscode.commands.executeCommand('workbench.action.findInFiles', arg);
	});
}

function registerGitHubPullRequestTitleAndDescriptionProvider(instantiationService: IInstantiationService): IDisposable {
	return instantiationService.createInstance(GitHubPullRequestProviders);
}
