/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Teenva AI. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { raceCancellationError } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Schemas } from '../../../../../../base/common/network.js';
import Severity from '../../../../../../base/common/severity.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../../../nls.js';
import { Action2 } from '../../../../../../platform/actions/common/actions.js';
import { IRemoteAgentHostService } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { createDecorator, IInstantiationService, ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IQuickInputService, IQuickPickItem } from '../../../../../../platform/quickinput/common/quickInput.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { ChatContextKeys } from '../../../common/actions/chatContextKeys.js';

/** The user's answers by host address, as a JSON object. Not synced: it is about this computer. */
export const AGENT_HOST_MODEL_ACCESS_STORAGE_KEY = 'chat.agentHost.remoteModelAccess';

export const IAgentHostModelAccessService = createDecorator<IAgentHostModelAccessService>('agentHostModelAccessService');

/** Which agent hosts on other machines may use the models of the user. */
export interface IAgentHostModelAccessService {
	readonly _serviceBrand: undefined;

	/** The hosts the user answered for. */
	readonly hosts: ReadonlyMap<string, boolean>;

	/** Stores the answer for a host. `undefined` forgets it, so the host's next request asks again. */
	setAllowed(address: string, allowed: boolean | undefined): void;

	/** Asks the user on the first request of a host. Requests that arrive meanwhile wait for the same answer. */
	requestAccess(address: string, token: CancellationToken): Promise<boolean>;

	getHostLabel(address: string): string;
}

export class AgentHostModelAccessService implements IAgentHostModelAccessService {

	declare readonly _serviceBrand: undefined;

	private readonly _questions = new Map<string, Promise<boolean>>();
	/** Hosts whose denied requests this window already reported. */
	private readonly _reported = new Set<string>();

	constructor(
		@IStorageService private readonly _storageService: IStorageService,
		@IDialogService private readonly _dialogService: IDialogService,
		@INotificationService private readonly _notificationService: INotificationService,
		@ILabelService private readonly _labelService: ILabelService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@ILogService private readonly _logService: ILogService,
	) { }

	get hosts(): ReadonlyMap<string, boolean> {
		const hosts = new Map<string, boolean>();
		const stored = this._storageService.getObject<Record<string, unknown>>(AGENT_HOST_MODEL_ACCESS_STORAGE_KEY, StorageScope.APPLICATION, {});
		for (const [address, allowed] of Object.entries(stored)) {
			if (typeof allowed === 'boolean') {
				hosts.set(address, allowed);
			}
		}
		return hosts;
	}

	setAllowed(address: string, allowed: boolean | undefined): void {
		const hosts = new Map(this.hosts);
		if (allowed === undefined) {
			hosts.delete(address);
		} else {
			hosts.set(address, allowed);
		}
		this._storageService.store(AGENT_HOST_MODEL_ACCESS_STORAGE_KEY, JSON.stringify(Object.fromEntries(hosts)), StorageScope.APPLICATION, StorageTarget.MACHINE);
		this._reported.delete(address);
		this._logService.info(`[AgentHostModelAccess] ${address}: ${allowed === undefined ? 'forgotten' : allowed ? 'allowed' : 'not allowed'}`);
	}

	async requestAccess(address: string, token: CancellationToken): Promise<boolean> {
		const stored = this.hosts.get(address);
		if (stored !== undefined) {
			if (!stored) {
				this._reportDenied(address);
			}
			return stored;
		}
		let question = this._questions.get(address);
		if (!question) {
			question = this._ask(address).finally(() => this._questions.delete(address));
			this._questions.set(address, question);
		}
		// The question stays open when a request is stopped, so its answer still counts for the next one.
		return raceCancellationError(question, token);
	}

	getHostLabel(address: string): string {
		if (address.startsWith(`${Schemas.vscodeRemote}://`)) {
			const { authority } = URI.parse(address);
			return this._labelService.getHostLabel(Schemas.vscodeRemote, authority) || authority;
		}
		// Looked up late: this service is used while the remote host service creates its connections.
		const host = this._instantiationService.invokeFunction(accessor => accessor.get(IRemoteAgentHostService)).connections.find(connection => connection.address === address);
		return host?.name || address;
	}

	private async _ask(address: string): Promise<boolean> {
		const label = this.getHostLabel(address);
		const { result } = await this._dialogService.prompt<boolean>({
			type: Severity.Warning,
			message: localize('agentHost.modelAccess.message', "Allow \"{0}\" to use your Teenva AI model?", label),
			detail: [
				localize('agentHost.modelAccess.detail', "The agent on this server sends its requests through this computer. Your API key stays here."),
				...(label === address ? [] : [localize('agentHost.modelAccess.address', "Server address: {0}", address)]),
			].join('\n\n'),
			buttons: [{ label: localize({ key: 'agentHost.modelAccess.allow', comment: ['&& denotes a mnemonic'] }, "&&Allow"), run: () => true }],
			cancelButton: { label: localize('agentHost.modelAccess.deny', "Don't Allow"), run: () => false },
		});
		const allowed = result === true;
		this.setAllowed(address, allowed);
		return allowed;
	}

	private _reportDenied(address: string): void {
		if (this._reported.has(address)) {
			return;
		}
		this._reported.add(address);
		this._notificationService.prompt(
			Severity.Warning,
			localize('agentHost.modelAccess.denied', "The agent on \"{0}\" cannot answer, because you did not allow this server to use your Teenva AI model.", this.getHostLabel(address)),
			[{ label: localize('agentHost.modelAccess.allowNow', "Allow"), run: () => this.setAllowed(address, true) }],
		);
	}
}

export class ManageAgentHostModelAccessAction extends Action2 {

	static readonly ID = 'workbench.action.chat.manageRemoteModelAccess';

	constructor() {
		super({
			id: ManageAgentHostModelAccessAction.ID,
			title: localize2('agentHost.modelAccess.manage', "Manage Model Access for Remote Servers"),
			category: localize2('teenva.ai.category', "Teenva AI"),
			precondition: ChatContextKeys.enabled,
			f1: true,
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const accessService = accessor.get(IAgentHostModelAccessService);
		const quickInputService = accessor.get(IQuickInputService);
		const allowedLabel = localize('agentHost.modelAccess.state.allowed', "Allowed");
		const deniedLabel = localize('agentHost.modelAccess.state.denied', "Not allowed");

		const hosts = [...accessService.hosts].map(([address, allowed]): IQuickPickItem & { readonly address: string } => {
			const label = accessService.getHostLabel(address);
			return { address, label, description: allowed ? allowedLabel : deniedLabel, ...(label === address ? {} : { detail: address }) };
		});
		const host = await quickInputService.pick(hosts, {
			placeHolder: hosts.length
				? localize('agentHost.modelAccess.pickHost', "Select a server to change its access to your Teenva AI model")
				: localize('agentHost.modelAccess.noHosts', "No server has asked for your Teenva AI model yet"),
		});
		if (!host) {
			return;
		}
		const choices: (IQuickPickItem & { readonly allowed: boolean | undefined })[] = [
			{ label: localize('agentHost.modelAccess.choice.allow', "Allow"), allowed: true },
			{ label: localize('agentHost.modelAccess.choice.deny', "Don't Allow"), allowed: false },
			{ label: localize('agentHost.modelAccess.choice.ask', "Ask Again"), allowed: undefined },
		];
		const choice = await quickInputService.pick(choices, { placeHolder: localize('agentHost.modelAccess.pickChoice', "May \"{0}\" use your Teenva AI model?", host.label) });
		if (choice) {
			accessService.setAllowed(host.address, choice.allowed);
		}
	}
}
