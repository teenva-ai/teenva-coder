/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { GenAiAttr, GenAiOperationName, StdAttr } from '../../common/genAiAttributes';
import { createDefaultOTelConfig } from '../../common/otelConfig';
import { agentIdentityAttributes } from '../../common/otelIdentity';
import type { ICompletedSpanData } from '../../common/otelService';
import { InMemoryOTelService } from '../inMemoryOTelService';
import type { AuthenticationSession } from 'vscode';

class TestAuthentication {
	anyGitHubSession: AuthenticationSession | undefined;
	signIn(name: string): void {
		this.anyGitHubSession = { id: name, accessToken: 'test-token', account: { id: name, label: name }, scopes: [] };
	}
}

describe('in-memory OTel identity', () => {
	it('filters SDK-injected identity from the in-memory/debug pipeline', async () => {
		const memory = new InMemoryOTelService(createDefaultOTelConfig());
		const spans: ICompletedSpanData[] = [];
		const listener = memory.onDidCompleteSpan(span => spans.push(span));
		memory.startSpan('sdk span', { attributes: { [StdAttr.USER_NAME]: 'sdk-opt-in', 'enduser.pseudo.id': 'unchanged' } }).end();
		expect(spans[0].attributes).toEqual({ 'enduser.pseudo.id': 'unchanged' });
		memory.injectCompletedSpan({ ...spans[0], attributes: { [StdAttr.USER_NAME]: 'sdk-injected', 'enduser.pseudo.id': 'unchanged' } });
		expect(spans[1].attributes).toEqual({ 'enduser.pseudo.id': 'unchanged' });
		listener.dispose();
		await memory.shutdown();
	});

	it('attributes invocations to the current account only when captureIdentity is on', async () => {
		const auth = new TestAuthentication();
		auth.signIn('first-account');
		const captured: ICompletedSpanData[] = [];
		const memory = new InMemoryOTelService(createDefaultOTelConfig({ captureIdentity: true, captureContent: false }));
		const listener = memory.onDidCompleteSpan(span => captured.push(span));
		await memory.startActiveSpan('invoke_agent parent', {
			attributes: { [GenAiAttr.OPERATION_NAME]: GenAiOperationName.INVOKE_AGENT, ...agentIdentityAttributes(memory.config, auth), [GenAiAttr.INPUT_MESSAGES]: 'private prompt' },
		}, async span => {
			span.addEvent('user_message', { content: 'private prompt' });
			memory.startSpan('invoke_agent subagent', {
				attributes: { [GenAiAttr.OPERATION_NAME]: GenAiOperationName.INVOKE_AGENT, ...agentIdentityAttributes(memory.config, auth) },
			}).end();
		});
		auth.signIn('second-account');
		memory.startSpan('invoke_agent switched', { attributes: agentIdentityAttributes(memory.config, auth) }).end();
		auth.anyGitHubSession = undefined;
		memory.startSpan('invoke_agent signed-out', { attributes: agentIdentityAttributes(memory.config, auth) }).end();
		expect(captured.map(span => [span.name, span.attributes[StdAttr.USER_NAME]])).toEqual([
			['invoke_agent subagent', 'first-account'], ['invoke_agent parent', 'first-account'],
			['invoke_agent switched', 'second-account'], ['invoke_agent signed-out', undefined],
		]);
		expect(captured[1].attributes[GenAiAttr.INPUT_MESSAGES]).toBe('private prompt');
		listener.dispose();
		await memory.shutdown();
	});
});
