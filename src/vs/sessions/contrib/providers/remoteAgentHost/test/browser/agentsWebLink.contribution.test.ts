/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { IRemoteAgentHostConnectionInfo, IRemoteAgentHostService, RemoteAgentHostConnectionStatus } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { ICachedTunnel, ITunnelAgentHostService } from '../../../../../../platform/agentHost/common/tunnelAgentHost.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { ISessionsProvidersChangeEvent, ISessionsProvidersService } from '../../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionNavigationRequest, ISessionsService } from '../../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IAgentHostFilterEntry, IAgentHostFilterService } from '../../../../../../workbench/contrib/sessions/common/agentHostFilter.js';
import { IAgentHostSessionsProvider } from '../../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { parseAgentsWebLink } from '../../../../../../workbench/contrib/sessions/common/agentsWebLink.js';
import { ISessionsChangeEvent, ISessionsManagementService } from '../../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISession } from '../../../../../../workbench/services/sessions/common/session.js';
import { followAgentsWebLink } from '../../browser/agentsWebLink.contribution.js';

suite('Agents web links', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	/**
	 * Follows a link while discovery finds two tunnels and a GitHub environment, then their sessions are listed, and
	 * returns what happens, in order. The user may pick another place first, or while the linked session is loading.
	 */
	async function follow(link: string, options: { readonly connected?: string; readonly navigatesFirst?: boolean; readonly picksPlace?: 'first' | 'whileLoading'; readonly sameIdTwice?: boolean } = {}): Promise<string[]> {
		const store = disposables.add(new DisposableStore());
		const log: string[] = [];
		const target = parseAgentsWebLink(link);
		assert.ok(target && target.kind !== 'cloud', link);
		const providersChanged = store.add(new Emitter<ISessionsProvidersChangeEvent>());
		const hostsChanged = store.add(new Emitter<void>());
		const hostSelected = store.add(new Emitter<string>());
		const tunnelsChanged = store.add(new Emitter<void>());
		const sessionsChanged = store.add(new Emitter<ISessionsChangeEvent>());
		let tunnels: ICachedTunnel[] = [];
		const providers: IAgentHostSessionsProvider[] = [];
		const hosts: IAgentHostFilterEntry[] = [];
		const sessions: ISession[] = [];
		const navigationRequest = observableValue<ISessionNavigationRequest | undefined>('navigationRequest', undefined);
		const navigate = (to: string) => {
			log.push(`open ${to}`);
			navigationRequest.set({ token: CancellationToken.None }, undefined);
		};
		const pickAnotherPlace = () => {
			log.push('pick another place');
			hostSelected.fire('another place');
		};

		store.add(followAgentsWebLink(target, {
			sessionsManagementService: upcastPartial<ISessionsManagementService>({
				getSessions: () => sessions,
				getSession: resource => sessions.find(session => isEqual(session.resource, resource)),
				resolveSessionResource: async resource => resource,
				acquireArchivedSessionItems: () => Disposable.None,
				archivedSessionItems: observableValue('archivedSessionItems', { available: true, state: 'idle' }),
				onDidChangeSessions: sessionsChanged.event,
			}),
			sessionsService: upcastPartial<ISessionsService>({ navigationRequest, openSession: async resource => navigate(resource.toString()) }),
			sessionsProvidersService: upcastPartial<ISessionsProvidersService>({ getProviders: () => providers, onDidChangeProviders: providersChanged.event }),
			agentHostFilterService: upcastPartial<IAgentHostFilterService>({
				hosts,
				onDidChange: hostsChanged.event,
				onDidSelectHost: hostSelected.event,
				setSelectedHostId: id => {
					log.push(`select ${id}`);
					hostSelected.fire(id);
				},
			}),
			// Hosts mint their sessions' resources from the IDs they share with other clients.
			agentHostConnectionsService: upcastPartial<IAgentHostConnectionsService>({ resolveSessionResourceIdentity: resource => ({ connectionAuthority: resource.scheme, backendSession: URI.from({ scheme: 'ahp-session', path: resource.path }) }) }),
			remoteAgentHostService: upcastPartial<IRemoteAgentHostService>({
				connections: options.connected ? [upcastPartial<IRemoteAgentHostConnectionInfo>({ address: options.connected, status: RemoteAgentHostConnectionStatus.connected })] : [],
				pendingConnections: [],
			}),
			tunnelAgentHostService: upcastPartial<ITunnelAgentHostService>({ getCachedTunnels: () => tunnels, onDidChangeTunnels: tunnelsChanged.event }),
			logService: new NullLogService(),
		}));
		if (options.navigatesFirst) {
			navigate('another session');
		}
		if (options.picksPlace === 'first') {
			pickAnotherPlace();
		}

		// Discovery finds the places, which the sessions providers and the place picker then list.
		tunnels = [{ tunnelId: 'tunnel-1', clusterId: 'cluster', name: 'My-Desktop' }, { tunnelId: 'tunnel-2', clusterId: 'cluster', name: 'laptop' }];
		tunnelsChanged.fire();
		const listed: ISession[] = [];
		for (const [address, label] of [['tunnel:tunnel-1', 'My-Desktop'], ['tunnel:tunnel-2', 'laptop'], ['cloudsandbox:env-1', 'Workstation']]) {
			const id = `agenthost-${address.replace(':', '__')}`;
			providers.push(upcastPartial<IAgentHostSessionsProvider>({ id, label, remoteAddress: address, connect: async () => { log.push(`connect ${label}`); } }));
			hosts.push(upcastPartial<IAgentHostFilterEntry>({ id, providerIds: [id] }));
			// Each host has a session with the same ID.
			listed.push(upcastPartial<ISession>({ providerId: id, resource: URI.parse(`remote-${address.replace(':', '__')}-teenva:/session-1`) }));
		}
		if (options.sameIdTwice) {
			// Retained sessions of different agents on one host may share a raw ID.
			listed.push(upcastPartial<ISession>({ providerId: 'agenthost-tunnel__tunnel-1', resource: URI.parse('remote-tunnel__tunnel-1-claude:/session-1') }));
		}
		providersChanged.fire({ added: providers, removed: [] });
		hostsChanged.fire();
		if (options.picksPlace === 'whileLoading') {
			pickAnotherPlace();
		}
		sessions.push(...listed);
		sessionsChanged.fire({ added: sessions, removed: [], changed: [] });
		await timeout(0);
		return log;
	}

	test('scopes to the place a link names once it is available, connects to it, and opens the session it names', async () => {
		assert.deepStrictEqual({
			tunnelByName: await follow('/agents/tunnel/my-desktop/session-1'),
			tunnelByIdAtRoot: await follow('/tunnel/TUNNEL-2'),
			connectedEnvironment: await follow('/agents/env/env-1/session-1', { connected: 'cloudsandbox:env-1' }),
			unknownTunnel: await follow('/agents/tunnel/other/session-1'),
			sameIdTwice: await follow('/agents/tunnel/my-desktop/session-1', { sameIdTwice: true }),
			navigatesFirst: await follow('/agents/tunnel/my-desktop/session-1', { navigatesFirst: true }),
			picksPlaceFirst: await follow('/agents/tunnel/my-desktop/session-1', { picksPlace: 'first' }),
			picksPlaceWhileLoading: await follow('/agents/tunnel/my-desktop/session-1', { picksPlace: 'whileLoading' }),
		}, {
			tunnelByName: ['select agenthost-tunnel__tunnel-1', 'connect My-Desktop', 'open remote-tunnel__tunnel-1-teenva:/session-1'],
			tunnelByIdAtRoot: ['select agenthost-tunnel__tunnel-2', 'connect laptop'],
			connectedEnvironment: ['select agenthost-cloudsandbox__env-1', 'open remote-cloudsandbox__env-1-teenva:/session-1'],
			unknownTunnel: [],
			sameIdTwice: ['select agenthost-tunnel__tunnel-1', 'connect My-Desktop'],
			navigatesFirst: ['open another session'],
			picksPlaceFirst: ['pick another place'],
			picksPlaceWhileLoading: ['select agenthost-tunnel__tunnel-1', 'connect My-Desktop', 'pick another place'],
		});
	});
});
