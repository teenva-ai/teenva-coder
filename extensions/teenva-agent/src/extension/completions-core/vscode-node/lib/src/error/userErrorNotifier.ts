/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createServiceIdentifier } from '../../../../../../util/common/services';
import { ICompletionsLogTargetService, Logger } from '../logger';
import { ICompletionsNotificationSender } from '../notificationSender';

const CERTIFICATE_ERRORS = ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'CERT_SIGNATURE_FAILURE'];
const errorMsg =
	'Your proxy connection requires a trusted certificate. Please make sure the proxy certificate and any issuers are configured correctly and trusted by your operating system.';

export const ICompletionsUserErrorNotifierService = createServiceIdentifier<ICompletionsUserErrorNotifierService>('ICompletionsUserErrorNotifierService');
export interface ICompletionsUserErrorNotifierService {
	readonly _serviceBrand: undefined;
	notifyUser(e: unknown): void;
}

export class UserErrorNotifier implements ICompletionsUserErrorNotifierService {
	declare _serviceBrand: undefined;
	private readonly notifiedErrorCodes: string[] = [];

	constructor(
		@ICompletionsLogTargetService private readonly _logTarget: ICompletionsLogTargetService,
		@ICompletionsNotificationSender private readonly _notificationSender: ICompletionsNotificationSender
	) { }

	notifyUser(e: unknown) {
		if (!(e instanceof Error)) { return; }
		const error: NodeJS.ErrnoException = e;
		if (error.code && CERTIFICATE_ERRORS.includes(error.code) && !this.didNotifyBefore(error.code)) {
			this.notifiedErrorCodes.push(error.code);
			void this.displayCertificateErrorNotification(error);
		}
	}

	private async displayCertificateErrorNotification(err: NodeJS.ErrnoException) {
		new Logger('certificates').error(this._logTarget, `${errorMsg} Original cause:`, err);
		await this._notificationSender.showWarningMessage(errorMsg);
	}

	private didNotifyBefore(code: string) {
		return this.notifiedErrorCodes.indexOf(code) !== -1;
	}
}
