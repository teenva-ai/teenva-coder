/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Must be the first import to ensure it evaluates before other imports.
import './disableProcessReport';

import { ExtensionContext } from 'vscode';
import { resolve } from '../../../util/vs/base/common/path';
import { setDatabaseSecretStorage } from '../../teenvaAgent/databaseConnections';
import { startLocalEmbeddings } from '../../teenvaAgent/modelInstallHost';
import { baseActivate } from '../vscode/extension';
import { vscodeNodeContributions } from './contributions';
import { registerServices } from './services';

// ###############################################################################################
// ###                                                                                         ###
// ###                 Node extension that runs ONLY in node.js extension host.                ###
// ###                                                                                         ###
// ### !!! Prefer to add code in ../vscode/extension.ts to support all extension runtimes !!!  ###
// ###                                                                                         ###
// ###############################################################################################

//#region TODO@bpasero this needs cleanup
import '../../intents/node/allIntents';

function configureDevPackages() {
	try {
		const sourceMapSupport = require('source-map-support');
		sourceMapSupport.install();
		const dotenv = require('dotenv');
		// Stay quiet: the extension host captures a stack for each console call, and source-map-support
		// then parses the large dist/extension.js.map, blocking activation. Set DOTENV_CONFIG_QUIET=false to see the log.
		dotenv.config({ path: [resolve(__dirname, '../.env')], quiet: true });
	} catch (err) {
		console.error(err);
	}
}
//#endregion

/** Teenva Knowledge base: bundled pack, saved server pack, rule layers and the 6-hourly sync. Off the activation path and never throws. */
function startTeenvaKnowledge(context: ExtensionContext): void {
	void (async () => {
		try {
			const [{ startKnowledgeHost }, { getBackendBoost }] = await Promise.all([import('../../teenvaAgent/knowledgePack'), import('../../teenvaAgent/teenvaBackend')]);
			await startKnowledgeHost(context.globalStorageUri.fsPath, context.subscriptions, getBackendBoost());
		} catch {
			// the bundled pack may still be available through ensureKnowledgePack(); without it best_practices errors clearly
		}
	})();
}

export function activate(context: ExtensionContext, forceActivation?: boolean) {
	setDatabaseSecretStorage(context.secrets);
	startTeenvaKnowledge(context);
	startLocalEmbeddings(context);
	return baseActivate({
		context,
		registerServices,
		contributions: vscodeNodeContributions,
		configureDevPackages,
		forceActivation
	});
}
