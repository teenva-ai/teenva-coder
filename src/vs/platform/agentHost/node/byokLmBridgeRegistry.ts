/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout } from '../../../base/common/async.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { getByokLmAgentModelId, IByokLmBridgeConnection, IByokLmModelInfo } from '../common/agentHostByokLm.js';

export const IByokLmBridgeRegistry = createDecorator<IByokLmBridgeRegistry>('byokLmBridgeRegistry');

/**
 * Node-side registry of renderer {@link IByokLmBridgeConnection}s keyed by
 * client id. Populated by the agent host's connection lifecycle (one entry per
 * connected renderer) and consumed by {@link IByokLmProxyService} (inference
 * routing) and {@link CopilotAgent} (model catalogue).
 *
 * **Single serving window, multiple connections.** BYOK is serviced by the
 * renderer LM API, whose BYOK models are a property of the user's installed
 * extensions, not of a particular window — so every window that registers the
 * handler exposes the same set. Both the main workbench and the dedicated Agents
 * app register it (each runs a full extension host whose LM API holds the same
 * BYOK models), so either can serve. A connection that connects without binding
 * the handler never pushes a snapshot and is treated as non-serving. The registry
 * therefore does NOT aggregate per-window model sets; it surfaces the models from
 * any one *serving* window (preferring one that actually has models) and routes
 * inference there, automatically excluding non-serving windows.
 *
 * **Push, not pull.** Each connection pushes its current model snapshot over
 * {@link IByokLmBridgeConnection.onDidChangeModels} (on subscribe and on every
 * change); the registry subscribes on {@link register}, caches each snapshot, and
 * fires {@link onDidChangeModels} when the serving model set changes. A connection
 * becomes "serving" once it pushes its first snapshot (even an empty one).
 */
export interface IByokLmBridgeRegistry {
	readonly _serviceBrand: undefined;

	/** Register a renderer connection. Disposing the result removes it. */
	register(clientId: string, connection: IByokLmBridgeConnection): IDisposable;

	/**
	 * The serving window's BYOK models, read synchronously from the cache (no
	 * enumeration). Use this for fast reads driven by {@link onDidChangeModels}.
	 * With `clientId`, that window's models are preferred.
	 */
	getModels(clientId?: string): readonly IByokLmModelInfo[];

	/**
	 * A connection that can serve BYOK inference, or `undefined` when none can.
	 * With `clientId`, that window is preferred as long as it has models, so a
	 * message is answered through the window that sent it. On a shared remote
	 * host another window can belong to another user.
	 */
	getServingConnection(clientId?: string): IByokLmBridgeConnection | undefined;

	/**
	 * Waits for the serving window to list the model with the agent model id
	 * `agentModelId` (see `getByokLmAgentModelId`). Resolves `true` once it does,
	 * and `false` when it does not within `timeoutMs` or `token` is cancelled.
	 *
	 * A renderer reports its BYOK models only once its extensions registered
	 * them, well after it connects, and an empty snapshot does not tell "none
	 * configured" from "not loaded yet" — so a caller that needs one specific
	 * model waits for that model rather than for the first snapshot.
	 */
	whenModelAvailable(agentModelId: string, timeoutMs: number, token: CancellationToken): Promise<boolean>;

	/**
	 * Subscribe to changes in the set of registered connections (a renderer
	 * connecting or disconnecting) or in the serving window's pushed models, so
	 * consumers can re-read {@link getModels}. Disposing the result removes the
	 * listener.
	 */
	onDidChangeModels(listener: () => void): IDisposable;
}

/**
 * Per-connection registry entry. `models` is `undefined` until the connection
 * pushes its first snapshot; a connection with defined `models` is "serving"
 * (it pushed, even an empty list). Non-serving windows (those that did not
 * register the BYOK handler and therefore never push) keep `models === undefined`.
 */
interface IConnectionEntry {
	readonly connection: IByokLmBridgeConnection;
	models: readonly IByokLmModelInfo[] | undefined;
	readonly store: DisposableStore;
}

export class ByokLmBridgeRegistry implements IByokLmBridgeRegistry {

	declare readonly _serviceBrand: undefined;

	private readonly _entries = new Map<string, IConnectionEntry>();
	private readonly _changeListeners = new Set<() => void>();

	/**
	 * @param _ownWindowOnly For hosts that several people can share: a request is
	 * answered only through the window that sent it, never through another one.
	 */
	constructor(private readonly _ownWindowOnly = false) { }

	onDidChangeModels(listener: () => void): IDisposable {
		this._changeListeners.add(listener);
		return toDisposable(() => {
			this._changeListeners.delete(listener);
		});
	}

	private _notifyChanged(): void {
		// Snapshot first: a listener may unsubscribe (mutating the set) while it
		// is being notified.
		for (const listener of [...this._changeListeners]) {
			listener();
		}
	}

	register(clientId: string, connection: IByokLmBridgeConnection): IDisposable {
		// Replace any prior entry for the same client id (e.g. a reconnect).
		this._entries.get(clientId)?.store.dispose();

		const store = new DisposableStore();
		const entry: IConnectionEntry = { connection, models: undefined, store };
		this._entries.set(clientId, entry);

		// Cache each pushed snapshot; notify only when the serving set changes.
		store.add(connection.onDidChangeModels(models => {
			// Drop the push if the entry was removed/replaced meanwhile.
			if (this._entries.get(clientId) !== entry) {
				return;
			}
			if (entry.models === undefined || !modelsEqual(entry.models, models)) {
				entry.models = models;
				this._notifyChanged();
			}
		}));

		// The connection set changed (a renderer connected).
		this._notifyChanged();

		return toDisposable(() => {
			if (this._entries.get(clientId) === entry) {
				this._entries.delete(clientId);
				entry.store.dispose();
				this._notifyChanged();
			}
		});
	}

	getModels(clientId?: string): readonly IByokLmModelInfo[] {
		return this._servingEntry(clientId)?.models ?? [];
	}

	getServingConnection(clientId?: string): IByokLmBridgeConnection | undefined {
		if (this._ownWindowOnly && clientId === undefined) {
			// Work without a sender. With several windows nobody knows whose model may be used.
			const populated = [...this._entries.values()].filter(entry => entry.models?.length);
			return populated.length === 1 ? populated[0].connection : undefined;
		}
		return this._servingEntry(clientId)?.connection;
	}

	whenModelAvailable(agentModelId: string, timeoutMs: number, token: CancellationToken): Promise<boolean> {
		const isAvailable = () => this.getModels().some(model => getByokLmAgentModelId(model) === agentModelId);
		if (isAvailable()) {
			return Promise.resolve(true);
		}
		if (token.isCancellationRequested) {
			return Promise.resolve(false);
		}
		return new Promise<boolean>(resolve => {
			const store = new DisposableStore();
			const settle = (available: boolean) => {
				store.dispose();
				resolve(available);
			};
			store.add(this.onDidChangeModels(() => {
				if (isAvailable()) {
					settle(true);
				}
			}));
			store.add(token.onCancellationRequested(() => settle(false)));
			disposableTimeout(() => settle(false), timeoutMs, store);
		});
	}

	/**
	 * A serving connection (`models` defined), preferring one whose model set is
	 * non-empty. All serving windows expose the same models, so any populated one
	 * is equivalent; the preference matters when a still-starting window pushes an
	 * empty list first — it must not shadow a peer that already has them. Falls
	 * back to a serving-but-empty window; non-serving windows are skipped.
	 */
	private _servingEntry(clientId?: string): IConnectionEntry | undefined {
		const preferred = clientId === undefined ? undefined : this._entries.get(clientId);
		if (preferred?.models?.length) {
			return preferred;
		}
		if (this._ownWindowOnly && clientId !== undefined) {
			return undefined;
		}
		let emptyFallback: IConnectionEntry | undefined;
		for (const entry of this._entries.values()) {
			if (entry.models === undefined) {
				continue;
			}
			if (entry.models.length > 0) {
				return entry;
			}
			emptyFallback ??= entry;
		}
		return emptyFallback;
	}
}

/** Shallow structural comparison of two model lists (order-sensitive). */
function modelsEqual(a: readonly IByokLmModelInfo[], b: readonly IByokLmModelInfo[]): boolean {
	if (a.length !== b.length) {
		return false;
	}
	return a.every((m, i) => {
		const n = b[i];
		return m.vendor === n.vendor
			&& m.id === n.id
			&& m.name === n.name
			&& m.modelIdentifier === n.modelIdentifier
			&& m.maxContextWindowTokens === n.maxContextWindowTokens
			&& m.maxPromptTokens === n.maxPromptTokens
			&& m.maxOutputTokens === n.maxOutputTokens
			&& m.supportsVision === n.supportsVision
			&& m.defaultReasoningEffort === n.defaultReasoningEffort
			&& arraysEqual(m.supportedReasoningEfforts, n.supportedReasoningEfforts);
	});
}

function arraysEqual(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
	return a === b || (a !== undefined && b !== undefined && a.length === b.length && a.every((value, index) => value === b[index]));
}

/**
 * No-op {@link IByokLmBridgeRegistry} for agent host entrypoints that do not
 * support BYOK.
 */
export class NullByokLmBridgeRegistry implements IByokLmBridgeRegistry {

	declare readonly _serviceBrand: undefined;

	register(): IDisposable {
		return Disposable.None;
	}

	getModels(): readonly IByokLmModelInfo[] {
		return [];
	}

	getServingConnection(): IByokLmBridgeConnection | undefined {
		return undefined;
	}

	whenModelAvailable(): Promise<boolean> {
		return Promise.resolve(false);
	}

	onDidChangeModels(): IDisposable {
		return Disposable.None;
	}
}
