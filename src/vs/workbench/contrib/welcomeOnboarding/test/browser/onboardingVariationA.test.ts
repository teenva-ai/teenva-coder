/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { $ } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { StopWatch } from '../../../../../base/common/stopwatch.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { AgentHostCopilotM365EnabledSettingId } from '../../../../../platform/chat/common/chatSettings.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDefaultAccountService } from '../../../../../platform/defaultAccount/common/defaultAccount.js';
import { IExtensionGalleryService, IExtensionManagementService } from '../../../../../platform/extensionManagement/common/extensionManagement.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { INotification, INotificationService } from '../../../../../platform/notification/common/notification.js';
import product from '../../../../../platform/product/common/product.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { ColorThemeData } from '../../../../services/themes/common/colorThemeData.js';
import { IWorkbenchThemeService } from '../../../../services/themes/common/workbenchThemeService.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { OnboardingVariationA } from '../../browser/onboardingVariationA.js';
import { IChatMicrosoftSignInProbeService } from '../../../chat/browser/chatSetup/chatSetupMicrosoftProbe.js';
import { ChatSetupStrategy, IChatSetupResult, IChatSetupRunOptions } from '../../../chat/browser/chatSetup/chatSetup.js';
import { gitHubEnterpriseUrisSetting } from '../../../../services/accounts/common/githubEnterprise.js';

suite('OnboardingVariationA', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => sinon.restore());

	function createOnboarding(configuration = new TestConfigurationService(), settingsUrl?: string, trusted = true, microsoftSignIn: IChatMicrosoftSignInProbeService = { _serviceBrand: undefined, offerMicrosoftSignIn: constObservable(false), notifySignInShown() { } }) {
		const container = mainWindow.document.body.appendChild($('div'));
		store.add(toDisposable(() => container.remove()));
		store.add(configuration.onDidChangeConfigurationEmitter);
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(ILayoutService, { activeContainer: container });
		instantiationService.stub(IWorkbenchThemeService, { getColorTheme: () => ColorThemeData.createLoadedEmptyTheme('test', '') });
		instantiationService.stub(IExtensionGalleryService, {});
		instantiationService.stub(IExtensionManagementService, {});
		instantiationService.stub(IDefaultAccountService, { resolveGitHubUrl: () => settingsUrl });
		instantiationService.stub(IConfigurationService, configuration);
		instantiationService.stub(IWorkspaceTrustManagementService, { isWorkspaceTrusted: () => trusted });
		instantiationService.stub(IChatMicrosoftSignInProbeService, microsoftSignIn);
		const logged: string[] = [];
		instantiationService.stub(ITelemetryService, {
			...NullTelemetryService,
			publicLog2: (name: string, data?: object) => {
				const event: Partial<Record<'action' | 'argument' | 'installResult' | 'provider', string>> = { ...data };
				if (name === 'welcomeOnboarding.actionExecuted') {
					logged.push(`action ${event.action}${event.argument ? ` ${event.argument}` : ''}`);
				} else if (name === 'commandCenter.chatInstall') {
					logged.push(`install ${event.installResult} ${event.provider}`);
				}
			},
		});
		const notifications: INotification['message'][] = [];
		instantiationService.stub(INotificationService, new class extends TestNotificationService {
			override notify(notification: INotification) {
				notifications.push(notification.message);
				return super.notify(notification);
			}
		}());
		const commandInvoked = new DeferredPromise<void>();
		const executeCommand = sinon.stub().callsFake(async () => {
			await commandInvoked.complete();
			return false;
		});
		instantiationService.stub(ICommandService, { executeCommand });
		const onboarding = store.add(instantiationService.createInstance(OnboardingVariationA));
		onboarding.show();
		return { onboarding, container, executeCommand, commandInvoked: commandInvoked.p, logged, notifications };
	}

	const defaultSignInButtons = ['Set up Teenva AI, emphasized, focused'];
	const defaultHero = { title: 'Welcome to Teenva Coder', subtitle: 'Bring your own model. No account required.' };
	const twoCopilotServices: IChatSetupResult = { success: undefined, dialogSkipped: false, copilotServices: [{ service: 'github', label: 'GitHub Copilot' }, { service: 'm365', label: 'Microsoft 365 Copilot' }] };

	async function triggerMicrosoftSignIn(onboarding: OnboardingVariationA): Promise<void> {
		void (onboarding as unknown as { _runMicrosoftSetup(options: Pick<IChatSetupRunOptions, 'returnCopilotServices' | 'copilotService'>, watch: StopWatch): Promise<void> })._runMicrosoftSetup({ returnCopilotServices: true }, StopWatch.create());
		await timeout(0);
	}

	function triggerEnterpriseSignIn(onboarding: OnboardingVariationA): void {
		void (onboarding as unknown as { _handleEnterpriseSignIn(): Promise<void> })._handleEnterpriseSignIn();
	}

	/** The welcome dialog where the agent host signs a Microsoft account in to Copilot; the setup command answers with the given results in turn. */
	function createMicrosoftOnboarding(...results: (IChatSetupResult | Promise<IChatSetupResult>)[]) {
		const f = createOnboarding(new TestConfigurationService({ [AgentHostCopilotM365EnabledSettingId]: true }), undefined, true, { _serviceBrand: undefined, offerMicrosoftSignIn: constObservable(true), notifySignInShown() { } });
		results.forEach((result, call) => f.executeCommand.onCall(call).returns(Promise.resolve(result)));
		const button = (label: string) => Array.from(f.container.querySelectorAll<HTMLButtonElement>('button')).find(candidate => (candidate.getAttribute('aria-label') ?? candidate.textContent) === label && candidate.style.display !== 'none');
		const click = async (label: string) => {
			const target = button(label);
			assert.ok(target, label);
			target.click();
			await timeout(0);
		};
		/** The sign-in step: what stands in place of its row of sign-in buttons, and what is around it. */
		const signInStep = () => {
			const row = f.container.querySelector('.onboarding-a-signin-actions');
			const describe = (element: Element) => [
				`${element.getAttribute('role') ? `[${element.getAttribute('role')}] ` : ''}${element.getAttribute('aria-label') ?? element.textContent}`,
				...(element.classList.contains('primary') ? ['emphasized'] : []),
				...(element === mainWindow.document.activeElement ? ['focused'] : []),
			].join(', ');
			return {
				step: f.container.querySelector('.onboarding-a-body')?.getAttribute('aria-label'),
				title: f.container.querySelector('.onboarding-a-signin-title')?.textContent,
				subtitle: f.container.querySelector('.onboarding-a-signin-subtitle')?.textContent,
				row: Array.from(row?.children ?? []).filter(element => (element as HTMLElement).style.display !== 'none').map(describe),
				rowName: row?.getAttribute('role') ? `[${row.getAttribute('role')}] ${mainWindow.document.getElementById(row.getAttribute('aria-labelledby') ?? '')?.textContent}` : undefined,
				back: !!button('Back'),
			};
		};
		const triggerMicrosoft = () => triggerMicrosoftSignIn(f.onboarding);
		const leaveSignInStep = () => (f.onboarding as unknown as { _nextStep(): void })._nextStep();
		return { ...f, click, signInStep, triggerMicrosoft, leaveSignInStep };
	}

	async function clickEnterpriseSignIn(onboarding: OnboardingVariationA): Promise<void> {
		triggerEnterpriseSignIn(onboarding);
		await timeout(0);
	}

	test('default sign-in shows Teenva setup actions and Microsoft setup can still run', async () => {
		const f = createOnboarding(undefined, undefined, true, { _serviceBrand: undefined, offerMicrosoftSignIn: constObservable(true), notifySignInShown() { } });
		f.executeCommand.resolves(false);
		assert.deepStrictEqual({
			...signInStepFromContainer(f.container),
			rowLabels: Array.from(f.container.querySelectorAll('.onboarding-a-signin-actions button')).map(button => button.getAttribute('aria-label')),
		}, {
			...defaultHero,
			step: 'Step 1 of 2: Welcome',
			row: defaultSignInButtons,
			rowLabels: ['Set up Teenva AI'],
		});
		await triggerMicrosoftSignIn(f.onboarding);
		assert.deepStrictEqual({
			commands: f.executeCommand.getCalls().map(call => call.args),
			stillOnSignIn: !!f.container.querySelector('.onboarding-a-signin-actions'),
		}, {
			commands: [['workbench.action.chat.triggerSetup', undefined, { disableChatViewReveal: true, setupStrategy: ChatSetupStrategy.SetupWithMicrosoftProvider, returnResult: true, returnCopilotServices: true }]],
			stillOnSignIn: true,
		});
	});

	function signInStepFromContainer(container: HTMLElement) {
		const row = container.querySelector('.onboarding-a-signin-actions');
		const describe = (element: Element) => [
			`${element.getAttribute('role') ? `[${element.getAttribute('role')}] ` : ''}${element.getAttribute('aria-label') ?? element.textContent}`,
			...(element.classList.contains('primary') ? ['emphasized'] : []),
			...(element === mainWindow.document.activeElement ? ['focused'] : []),
		].join(', ');
		return {
			step: container.querySelector('.onboarding-a-body')?.getAttribute('aria-label'),
			title: container.querySelector('.onboarding-a-signin-title')?.textContent,
			subtitle: container.querySelector('.onboarding-a-signin-subtitle')?.textContent,
			row: Array.from(row?.children ?? []).filter(element => (element as HTMLElement).style.display !== 'none').map(describe),
		};
	}

	test('Microsoft setup by the agent host shows the waiting line in place of the sign-in buttons and asks setup to return the Copilot services', async () => {
		const pending = new DeferredPromise<IChatSetupResult>();
		const f = createMicrosoftOnboarding(pending.p);
		await f.triggerMicrosoft();
		assert.deepStrictEqual({ commands: f.executeCommand.getCalls().map(call => call.args), ...f.signInStep() }, {
			commands: [['workbench.action.chat.triggerSetup', undefined, { disableChatViewReveal: true, setupStrategy: ChatSetupStrategy.SetupWithMicrosoftProvider, returnResult: true, returnCopilotServices: true }]],
			step: 'Step 1 of 2: Welcome', ...defaultHero,
			row: ['[status] Waiting for Microsoft sign-in to complete..., focused'], rowName: undefined, back: false,
		});
		await pending.complete({ success: undefined, dialogSkipped: false });
	});

	test('an account offered two Copilot services chooses in the sign-in step, and setup is started again with the choice', async () => {
		const second = new DeferredPromise<IChatSetupResult>();
		const f = createMicrosoftOnboarding(twoCopilotServices, second.p);
		await f.triggerMicrosoft();
		const choice = { ...f.signInStep(), marks: Array.from(f.container.querySelectorAll('.onboarding-a-signin-actions .onboarding-a-provider-mark')).map(mark => mark.classList.item(1)) };
		await f.click('Microsoft 365 Copilot');
		const waiting = f.signInStep().row;
		await second.complete({ success: true, dialogSkipped: false });
		await timeout(0);
		assert.deepStrictEqual({ choice, waiting, then: f.signInStep().step, secondStart: f.executeCommand.getCalls().map(call => call.args)[1], logged: f.logged }, {
			choice: {
				step: 'Step 1 of 2: Welcome', title: defaultHero.title, subtitle: 'Your Microsoft account can use more than one Teenva AI service.',
				row: ['GitHub Copilot, emphasized, focused', 'Microsoft 365 Copilot'], rowName: '[group] Your Microsoft account can use more than one Teenva AI service.', back: true,
				marks: ['github', 'microsoft'],
			},
			waiting: ['[status] Waiting for Microsoft sign-in to complete..., focused'],
			then: 'Step 2 of 2: Make It Yours',
			secondStart: ['workbench.action.chat.triggerSetup', undefined, { disableChatViewReveal: true, setupStrategy: ChatSetupStrategy.SetupWithMicrosoftProvider, returnResult: true, copilotService: 'm365' }],
			logged: ['action chooseCopilotService m365', 'install installed microsoft'],
		});
	});

	for (const leave of ['Back', 'Escape'] as const) {
		test(`${leave} at the Copilot service choice returns to the sign-in buttons and keeps the welcome dialog open`, async () => {
			const f = createMicrosoftOnboarding(twoCopilotServices);
			await f.triggerMicrosoft();
			const pressEscape = () => mainWindow.document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
			if (leave === 'Back') {
				await f.click('Back');
			} else {
				pressEscape();
			}
			const after = { ...f.signInStep(), open: !f.container.querySelector('.onboarding-a-overlay.exiting'), setupCalls: f.executeCommand.callCount, logged: [...f.logged] };
			pressEscape();
			assert.deepStrictEqual({ after, closedByEscapeAtTheSignInButtons: !!f.container.querySelector('.onboarding-a-overlay.exiting') }, {
				after: {
					step: 'Step 1 of 2: Welcome', ...defaultHero, row: defaultSignInButtons, rowName: undefined, back: false,
					open: true, setupCalls: 1, logged: ['action cancelCopilotServiceChoice'],
				},
				closedByEscapeAtTheSignInButtons: true,
			});
		});
	}

	test('an account offered one Copilot service goes on to the next step without a choice', async () => {
		const f = createMicrosoftOnboarding({ success: true, dialogSkipped: false });
		await f.triggerMicrosoft();
		assert.deepStrictEqual({ step: f.signInStep().step, setupCalls: f.executeCommand.callCount, logged: f.logged }, {
			step: 'Step 2 of 2: Make It Yours', setupCalls: 1, logged: ['install installed microsoft'],
		});
	});

	for (const failingStart of [1, 2]) {
		test(`a Microsoft setup that fails in its ${failingStart === 1 ? 'first' : 'second'} start, which setup has already reported, returns to the sign-in buttons and shows nothing more`, async () => {
			const failed: IChatSetupResult = { success: false, dialogSkipped: false, errorAlreadyHandled: true, error: new Error('Copilot setup could not be completed.') };
			const f = createMicrosoftOnboarding(...(failingStart === 1 ? [failed] : [twoCopilotServices, failed]));
			await f.triggerMicrosoft();
			if (failingStart === 2) {
				await f.click('GitHub Copilot');
			}
			assert.deepStrictEqual({ ...f.signInStep(), setupCalls: f.executeCommand.callCount, notifications: f.notifications }, {
				step: 'Step 1 of 2: Welcome', ...defaultHero, row: defaultSignInButtons, rowName: undefined, back: false,
				setupCalls: failingStart, notifications: [],
			});
		});
	}

	for (const left of ['closing the welcome dialog', 'moving on to the next step'] as const) {
		test(`Copilot services that arrive after ${left} are not asked about`, async () => {
			const pending = new DeferredPromise<IChatSetupResult>();
			const f = createMicrosoftOnboarding(pending.p);
			await f.triggerMicrosoft();
			if (left === 'closing the welcome dialog') {
				await f.click('Close');
				f.container.querySelector('.onboarding-a-overlay.exiting')?.dispatchEvent(new mainWindow.Event('transitionend'));
			} else {
				f.leaveSignInStep();
			}
			await pending.complete(twoCopilotServices);
			await timeout(0);
			const arrived = { open: !!f.container.querySelector('.onboarding-a-overlay'), step: f.signInStep().step };
			// Back on the sign-in step: by its Back button, or by showing the welcome dialog again.
			if (arrived.open) {
				await f.click('Back');
			} else {
				f.onboarding.show();
			}
			assert.deepStrictEqual({ arrived, backOnTheSignInStep: f.signInStep().row, setupCalls: f.executeCommand.callCount }, {
				arrived: left === 'closing the welcome dialog' ? { open: false, step: undefined } : { open: true, step: 'Step 2 of 2: Make It Yours' },
				backOnTheSignInStep: defaultSignInButtons, setupCalls: 1,
			});
		});
	}

	for (const [arriving, result] of [['Copilot services', twoCopilotServices], ['a setup without success', { success: undefined, dialogSkipped: false }]] as const) {
		test(`${arriving} arriving after the sign-in step was left and shown again leave it as it is, also its GitHub Enterprise form`, async () => {
			const pending = new DeferredPromise<IChatSetupResult>();
			const f = createMicrosoftOnboarding(pending.p);
			await f.triggerMicrosoft();
			f.leaveSignInStep();
			await f.click('Back');
			const shownAgain = f.signInStep().row;
			triggerEnterpriseSignIn(f.onboarding);
			await timeout(0);
			const input = f.container.querySelector<HTMLInputElement>('.onboarding-a-signin-ghe-input input');
			assert.ok(input);
			input.value = 'octocat';
			input.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
			await pending.complete(result);
			await timeout(0);
			const form = f.container.querySelector<HTMLInputElement>('.onboarding-a-signin-ghe-input input');
			assert.deepStrictEqual({ shownAgain, sameForm: form === input, typed: form?.value, focused: form === mainWindow.document.activeElement, subtitle: f.signInStep().subtitle, setupCalls: f.executeCommand.callCount }, {
				shownAgain: defaultSignInButtons,
				sameForm: true, typed: 'octocat', focused: true, subtitle: defaultHero.subtitle, setupCalls: 1,
			});
		});
	}

	for (const [ending, result, expected] of [
		['the Copilot services', twoCopilotServices, { step: 'Step 1 of 2: Welcome', row: ['GitHub Copilot, emphasized, focused', 'Microsoft 365 Copilot'], logged: ['action back'] }],
		['success', { success: true, dialogSkipped: false }, { step: 'Step 2 of 2: Make It Yours', row: [], logged: ['action back', 'install installed microsoft'] }],
	] as const) {
		test(`a setup started a second time while the first is still running is applied once when it ends with ${ending}`, async () => {
			// Setup runs one at a time: a second start gets the result of the one that is running.
			const pending = new DeferredPromise<IChatSetupResult>();
			const f = createMicrosoftOnboarding(pending.p, pending.p);
			await f.triggerMicrosoft();
			f.leaveSignInStep();
			await f.click('Back');
			await f.triggerMicrosoft();
			await pending.complete(result);
			await timeout(0);
			const step = f.signInStep();
			assert.deepStrictEqual({ step: step.step, row: step.row ?? [], logged: f.logged }, expected);
		});
	}

	test('the waiting line of an enterprise sign-in takes the focus and is a status', async () => {
		const pending = new DeferredPromise<boolean>();
		const { container, executeCommand, onboarding } = createOnboarding(new TestConfigurationService({ [gitHubEnterpriseUrisSetting]: ['https://a.ghe.com'] }));
		executeCommand.onCall(0).returns(pending.p);
		await clickEnterpriseSignIn(onboarding);
		const waiting = container.querySelector('.onboarding-a-signin-ghe-progress');
		assert.deepStrictEqual({ text: waiting?.textContent, role: waiting?.getAttribute('role'), focused: waiting === mainWindow.document.activeElement }, {
			text: `Waiting for ${product.defaultChatAgent?.provider.enterprise.name} sign-in to complete...`, role: 'status', focused: true,
		});
		await pending.complete(false);
	});

	const visibleButtons = (container: HTMLElement) => Array.from(container.querySelectorAll<HTMLElement>('.onboarding-a-signin-actions button, .onboarding-a-footer button'))
		.filter(button => button.style.display !== 'none' && button.parentElement?.parentElement?.style.display !== 'none')
		.map(button => button.textContent);

	for (const [ending, finish] of [
		['saved', (form: DeferredPromise<boolean>) => form.complete(true)],
		['cancelled', (form: DeferredPromise<boolean>) => form.complete(false)],
	] as const) {
		test(`the only button of the first step shows the model form above the welcome dialog and moves on once it is ${ending}`, async () => {
			const form = new DeferredPromise<boolean>();
			const { container, executeCommand } = createOnboarding();
			executeCommand.returns(form.p);
			const overlay = container.querySelector('.onboarding-a-overlay')!;
			const state = () => ({ step: container.querySelector('.onboarding-a-body')?.getAttribute('aria-label'), buttons: visibleButtons(container), belowForm: overlay.classList.contains('setup-open') });

			const before = state();
			const setup = container.querySelector<HTMLButtonElement>('[aria-label="Set up Teenva AI"]')!;
			setup.click();
			setup.click();
			const during = state();
			await finish(form);
			await timeout(0);

			assert.deepStrictEqual({ before, during, after: state(), commands: executeCommand.getCalls().map(call => call.args) }, {
				before: { step: 'Step 1 of 2: Welcome', buttons: ['Set up Teenva AI'], belowForm: false },
				during: { step: 'Step 1 of 2: Welcome', buttons: ['Set up Teenva AI'], belowForm: true },
				after: { step: 'Step 2 of 2: Make It Yours', buttons: ['Back', 'Get Started'], belowForm: false },
				commands: [['teenva.ai.setup']],
			});
		});
	}

	test('default sign-in focus is stable when Microsoft availability changes', () => {
		const observed = [];
		for (const externalFocus of [false, true]) {
			const offered = observableValue('offerMicrosoft', false);
			const { container } = createOnboarding(undefined, undefined, true, { _serviceBrand: undefined, offerMicrosoftSignIn: offered, notifySignInShown() { } });
			const externalButton = mainWindow.document.body.appendChild($('button'));
			store.add(toDisposable(() => externalButton.remove()));
			const original = container.querySelector<HTMLButtonElement>('[aria-label="Set up Teenva AI"]')!;
			(externalFocus ? externalButton : original).focus();
			offered.set(true, undefined);
			observed.push({ externalFocus, correctFocus: mainWindow.document.activeElement === (externalFocus ? externalButton : original) });
			if (!externalFocus) {
				mainWindow.document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
				container.querySelector('.onboarding-a-overlay.exiting')?.dispatchEvent(new mainWindow.Event('transitionend'));
				observed.push({ dismissedByEscape: !container.querySelector('.onboarding-a-overlay') });
			}
		}
		assert.deepStrictEqual(observed, [
			{ externalFocus: false, correctFocus: true }, { dismissedByEscape: true }, { externalFocus: true, correctFocus: true },
		]);
	});

	test('default sign-in step has no Copilot terms disclaimer', () => {
		const { container } = createOnboarding(undefined, 'https://tenant.ghe.com/settings/copilot/features');
		assert.strictEqual(container.querySelector('.onboarding-a-signin-disclaimer'), null);
		assert.strictEqual(container.querySelector('.onboarding-a-signin-footer'), null);
	});

	test('default sign-in step does not surface Microsoft sign-in controls', () => {
		const offered = observableValue('offerMicrosoftSignIn', false);
		let shown = 0;
		const { container } = createOnboarding(undefined, undefined, true, {
			_serviceBrand: undefined,
			offerMicrosoftSignIn: offered,
			notifySignInShown: () => { shown++; },
		});
		const microsoftButton = () => container.querySelector<HTMLElement>('.onboarding-a-signin-actions button[aria-label="Continue with Microsoft"]');
		offered.set(true, undefined);

		assert.deepStrictEqual({ shown, exists: !!microsoftButton() }, {
			shown: 0,
			exists: false,
		});
	});

	for (const uris of [['https://a.ghe.com', 'https://b.ghe.com'], ['https://b.ghe.com', 'https://a.ghe.com']]) {
		test(`enterprise setup leaves host selection to authentication (${uris.join(', ')})`, async () => {
			const configuration = new TestConfigurationService({ [gitHubEnterpriseUrisSetting]: uris, 'github-enterprise.uri': 'https://legacy.ghe.com' });
			const { container, executeCommand, commandInvoked, onboarding } = createOnboarding(configuration);
			await clickEnterpriseSignIn(onboarding);
			await commandInvoked;
			await executeCommand.firstCall.returnValue;
			assert.deepStrictEqual({
				commands: executeCommand.getCalls().map(call => call.args),
				hosts: configuration.getValue(gitHubEnterpriseUrisSetting),
				hasInstanceInput: !!container.querySelector('.onboarding-a-signin-ghe-input')
			}, {
				commands: [['workbench.action.chat.triggerSetup', undefined, { disableChatViewReveal: true, setupStrategy: ChatSetupStrategy.SetupWithEnterpriseProvider }]],
				hosts: uris,
				hasInstanceInput: false
			});
		});
	}

	test('explicit empty configuration prompts for enrollment without preselecting the deprecated host', async () => {
		const configuration = new TestConfigurationService({ [gitHubEnterpriseUrisSetting]: [], 'github-enterprise.uri': 'https://legacy.ghe.com' });
		const { container, executeCommand, onboarding } = createOnboarding(configuration);
		await clickEnterpriseSignIn(onboarding);
		assert.deepStrictEqual({
			value: container.querySelector<HTMLInputElement>('.onboarding-a-signin-ghe-input input')?.value,
			commands: executeCommand.getCalls()
		}, { value: '', commands: [] });
	});

	for (const values of [
		{ 'github-enterprise.uri': 'not-a-url' },
		{ [gitHubEnterpriseUrisSetting]: ['not-a-url'] },
		{ [gitHubEnterpriseUrisSetting]: ['https://valid.ghe.com', 'not-a-url'] },
	]) {
		test(`corrects invalid enterprise URLs without discarding other hosts (${JSON.stringify(values)})`, async () => {
			const configuration = new TestConfigurationService({ ...values });
			sinon.stub(configuration, 'updateValue').callsFake((key, value) => configuration.setUserConfiguration(key, value));
			const { container, executeCommand, commandInvoked, onboarding } = createOnboarding(configuration);
			await clickEnterpriseSignIn(onboarding);
			const input = container.querySelector<HTMLInputElement>('.onboarding-a-signin-ghe-input input');
			assert.strictEqual(input?.value, 'not-a-url');
			assert.ok(input);
			input.value = 'https://corrected.ghe.com';
			input.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
			input.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
			await commandInvoked;
			await executeCommand.firstCall.returnValue;
			assert.deepStrictEqual({
				hosts: configuration.getValue(gitHubEnterpriseUrisSetting),
				setupCalls: executeCommand.callCount
			}, {
				hosts: [...(values[gitHubEnterpriseUrisSetting] ?? []).filter(uri => uri !== 'not-a-url'), 'https://corrected.ghe.com'],
				setupCalls: 1
			});
		});
	}

	test('cancelling enterprise URL correction does not change the host list', async () => {
		const hosts = ['https://valid.ghe.com', 'not-a-url'];
		const configuration = new TestConfigurationService({ [gitHubEnterpriseUrisSetting]: hosts });
		const write = sinon.stub(configuration, 'updateValue').resolves();
		const { container, executeCommand, onboarding } = createOnboarding(configuration);
		await clickEnterpriseSignIn(onboarding);
		const input = container.querySelector<HTMLInputElement>('.onboarding-a-signin-ghe-input input');
		assert.ok(input);
		input.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
		assert.deepStrictEqual({
			hosts: configuration.getValue(gitHubEnterpriseUrisSetting),
			writes: write.callCount,
			setupCalls: executeCommand.callCount
		}, { hosts, writes: 0, setupCalls: 0 });
	});

	test('Copilot enrollment rejects a GHES URL without changing general enterprise configuration', async () => {
		const hosts = ['https://github.example.com', 'not-a-url'];
		const configuration = new TestConfigurationService({ [gitHubEnterpriseUrisSetting]: hosts });
		const write = sinon.stub(configuration, 'updateValue').resolves();
		const { container, executeCommand, onboarding } = createOnboarding(configuration);
		await clickEnterpriseSignIn(onboarding);
		const input = container.querySelector<HTMLInputElement>('.onboarding-a-signin-ghe-input input');
		assert.ok(input);
		input.value = 'https://another-server.example.com';
		input.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
		input.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		assert.deepStrictEqual({
			hosts: configuration.getValue(gitHubEnterpriseUrisSetting),
			writes: write.callCount,
			setupCalls: executeCommand.callCount,
			message: container.querySelector('.onboarding-a-signin-ghe-message')?.textContent
		}, { hosts, writes: 0, setupCalls: 0, message: 'Enter a GHE.com instance name or HTTPS URL.' });
	});

	test('a GHES-only configuration prompts for a cloud instance and preserves the server', async () => {
		const configuration = new TestConfigurationService({ [gitHubEnterpriseUrisSetting]: ['https://github.example.com/Team'] });
		sinon.stub(configuration, 'updateValue').callsFake((key, value) => configuration.setUserConfiguration(key, value));
		const { container, executeCommand, commandInvoked, onboarding } = createOnboarding(configuration);
		await clickEnterpriseSignIn(onboarding);
		const input = container.querySelector<HTMLInputElement>('.onboarding-a-signin-ghe-input input');
		assert.ok(input);
		assert.deepStrictEqual({ value: input.value, setupCalls: executeCommand.callCount }, { value: '', setupCalls: 0 });
		input.value = 'https://cloud.ghe.com';
		input.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
		input.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		await commandInvoked;
		await executeCommand.firstCall.returnValue;
		assert.deepStrictEqual(configuration.getValue(gitHubEnterpriseUrisSetting), ['https://github.example.com/Team', 'https://cloud.ghe.com']);
	});

	test('correction preserves hosts added while the invalid URI is being edited', async () => {
		const configuration = new TestConfigurationService({ [gitHubEnterpriseUrisSetting]: ['https://valid.ghe.com', 'not-a-url'] });
		sinon.stub(configuration, 'updateValue').callsFake((key, value) => configuration.setUserConfiguration(key, value));
		const { container, executeCommand, commandInvoked, onboarding } = createOnboarding(configuration);
		await clickEnterpriseSignIn(onboarding);
		await configuration.setUserConfiguration(gitHubEnterpriseUrisSetting, ['https://valid.ghe.com', 'not-a-url', 'https://added.ghe.com']);
		const input = container.querySelector<HTMLInputElement>('.onboarding-a-signin-ghe-input input');
		assert.ok(input);
		input.value = 'https://corrected.ghe.com';
		input.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
		input.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		await commandInvoked;
		await executeCommand.firstCall.returnValue;
		assert.deepStrictEqual(configuration.getValue(gitHubEnterpriseUrisSetting), ['https://valid.ghe.com', 'https://added.ghe.com', 'https://corrected.ghe.com']);
	});

	test('repairs each invalid URI before starting setup and focuses the next correction', async () => {
		const configuration = new TestConfigurationService({ [gitHubEnterpriseUrisSetting]: ['first invalid', 'second invalid'] });
		sinon.stub(configuration, 'updateValue').callsFake((key, value) => configuration.setUserConfiguration(key, value));
		const { container, executeCommand, commandInvoked, onboarding } = createOnboarding(configuration);
		await clickEnterpriseSignIn(onboarding);
		const first = container.querySelector<HTMLInputElement>('.onboarding-a-signin-ghe-input input');
		assert.ok(first);
		const nextPrompt = new DeferredPromise<void>();
		const observer = new mainWindow.MutationObserver(() => {
			if (container.querySelector<HTMLInputElement>('.onboarding-a-signin-ghe-input input')?.value === 'second invalid') {
				nextPrompt.complete();
			}
		});
		store.add(toDisposable(() => observer.disconnect()));
		observer.observe(container, { childList: true, subtree: true });
		first.value = 'https://first.ghe.com';
		first.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
		first.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		await nextPrompt.p;
		observer.disconnect();
		const second = container.querySelector<HTMLInputElement>('.onboarding-a-signin-ghe-input input');
		assert.ok(second);
		assert.deepStrictEqual({ setupCalls: executeCommand.callCount, focused: mainWindow.document.activeElement === second }, { setupCalls: 0, focused: true });
		second.value = 'https://second.ghe.com';
		second.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
		second.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		await commandInvoked;
		await executeCommand.firstCall.returnValue;
		assert.deepStrictEqual(configuration.getValue(gitHubEnterpriseUrisSetting), ['https://first.ghe.com', 'https://second.ghe.com']);
	});

	test('enrollment preserves hosts added while the instance prompt is open', async () => {
		const configuration = new TestConfigurationService({ [gitHubEnterpriseUrisSetting]: [] });
		const update = sinon.stub(configuration, 'updateValue').callsFake((key, value) => configuration.setUserConfiguration(key, value));
		const { container, executeCommand, commandInvoked, onboarding } = createOnboarding(configuration);
		await clickEnterpriseSignIn(onboarding);
		await configuration.setUserConfiguration(gitHubEnterpriseUrisSetting, ['https://other.ghe.com']);
		const input = container.querySelector<HTMLInputElement>('.onboarding-a-signin-ghe-input input');
		assert.ok(input);
		input.value = 'chosen';
		input.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
		input.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		await commandInvoked;
		await executeCommand.firstCall.returnValue;
		assert.deepStrictEqual({
			writes: update.getCalls().map(call => call.args),
			setupCalls: executeCommand.callCount
		}, {
			writes: [[gitHubEnterpriseUrisSetting, ['https://other.ghe.com', 'https://chosen.ghe.com'], ConfigurationTarget.USER]],
			setupCalls: 1
		});
	});

	test('untrusted workspace configuration does not prompt over a legacy user host', async () => {
		const configuration = new TestConfigurationService({ [gitHubEnterpriseUrisSetting]: [], 'github-enterprise.uri': 'https://legacy.ghe.com' });
		sinon.stub(configuration, 'inspect').returns({ defaultValue: [], workspaceValue: [], value: [] });
		const { container, executeCommand, commandInvoked, onboarding } = createOnboarding(configuration, undefined, false);
		await clickEnterpriseSignIn(onboarding);
		await commandInvoked;
		await executeCommand.firstCall.returnValue;
		assert.deepStrictEqual({
			setupCalls: executeCommand.callCount,
			hasInstanceInput: !!container.querySelector('.onboarding-a-signin-ghe-input')
		}, { setupCalls: 1, hasInstanceInput: false });
	});

	test('untrusted enrollment writes a user host rather than the ignored workspace setting', async () => {
		const configuration = new TestConfigurationService({ [gitHubEnterpriseUrisSetting]: [] });
		sinon.stub(configuration, 'inspect').callsFake(key => ({ defaultValue: [], userValue: configuration.getValue(key), workspaceValue: [], value: configuration.getValue(key) }));
		const update = sinon.stub(configuration, 'updateValue').callsFake((key, value) => configuration.setUserConfiguration(key, value));
		const { container, executeCommand, commandInvoked, onboarding } = createOnboarding(configuration, undefined, false);
		await clickEnterpriseSignIn(onboarding);
		const input = container.querySelector<HTMLInputElement>('.onboarding-a-signin-ghe-input input');
		assert.ok(input);
		input.value = 'chosen';
		input.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
		input.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		await commandInvoked;
		await executeCommand.firstCall.returnValue;
		assert.deepStrictEqual(update.firstCall.args, [gitHubEnterpriseUrisSetting, ['https://chosen.ghe.com'], ConfigurationTarget.USER]);
	});
});
