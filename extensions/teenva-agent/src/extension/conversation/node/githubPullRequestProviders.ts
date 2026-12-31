/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Disposable } from 'vscode';
import * as l10n from '@vscode/l10n';
import { IExtensionsService } from '../../../platform/extensions/common/extensionsService';
import { ILogService } from '../../../platform/log/common/logService';
import { DisposableStore } from '../../../util/vs/base/common/lifecycle';
import { IInstantiationService } from '../../../util/vs/platform/instantiation/common/instantiation';
import { Extension } from '../../../vscodeTypes';
import { API } from '../../githubPullRequest';
import { GitHubPullRequestTitleAndDescriptionGenerator } from '../../prompt/node/githubPullRequestTitleAndDescriptionGenerator';

export class GitHubPullRequestProviders implements Disposable {
	private gitHubExtensionApi: API | undefined;
	protected readonly disposables: DisposableStore = new DisposableStore();

	constructor(
		@ILogService protected readonly logService: ILogService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IExtensionsService private readonly extensionService: IExtensionsService,
	) {
		this.initializeGitHubPRExtensionApi();
	}
	dispose() {
		this.disposables.dispose();
	}

	private getExtension(): Extension<API> | undefined {
		return this.extensionService.getExtension('github.vscode-pull-request-github');
	}

	private initializeGitHubPRExtensionApi() {
		let githubPRExtension = this.getExtension();

		const initialize = async () => {
			if (githubPRExtension) {
				const extension = await githubPRExtension!.activate();
				this.logService.info('Successfully activated the GitHub.vscode-pull-request-github extension.');

				this.gitHubExtensionApi = extension;
				this.registerTitleAndDescriptionProvider();
			}
		};

		if (githubPRExtension) {
			initialize();
		} else {
			this.logService.info('GitHub.vscode-pull-request-github extension is not yet activated.');

			const listener = this.extensionService.onDidChange(() => {
				githubPRExtension = this.getExtension();
				if (githubPRExtension) {
					initialize();
					listener.dispose();
				}
			});
			this.disposables.add(listener);
		}
	}

	private titleAndDescriptionProvider: GitHubPullRequestTitleAndDescriptionGenerator | undefined;
	private async registerTitleAndDescriptionProvider() {
		if (!this.gitHubExtensionApi) {
			return;
		}
		try {
			if (!this.titleAndDescriptionProvider) {
				this.titleAndDescriptionProvider = this.disposables.add(this.instantiationService.createInstance(GitHubPullRequestTitleAndDescriptionGenerator));
			}
			// This string "Teenva AI" needs to be in here. It's how we an tell which provider to use in the PR extension.
			this.disposables.add(this.gitHubExtensionApi.registerTitleAndDescriptionProvider(l10n.t('Generate with Teenva AI'), this.titleAndDescriptionProvider));
			this.logService.info('Successfully registered GitHub PR title and description provider.');
		} catch (e) {
			// Catch errors in case there's a breaking API change.
		}
	}
}
