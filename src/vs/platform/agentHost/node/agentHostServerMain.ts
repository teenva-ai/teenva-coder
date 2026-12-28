/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Standalone agent host server with WebSocket protocol transport.
// Start with: node out/vs/platform/agentHost/node/agentHostServerMain.js [--port <port>] [--host <host>] [--connection-token <token>] [--connection-token-file <path>] [--without-connection-token] [--enable-mock-agent] [--claude-sdk-root <path>] [--codex-sdk-root <path>] [--shutdown-timeout <ms>] [--quiet] [--log <level>]

import { fileURLToPath } from 'url';

// This standalone process isn't bootstrapped via bootstrap-esm.ts, so we must
// set _VSCODE_FILE_ROOT ourselves so that FileAccess can resolve module paths.
// This file lives at out/vs/platform/agentHost/node/ - the root is `out/`.
globalThis._VSCODE_FILE_ROOT = fileURLToPath(new URL('../../../..', import.meta.url));

import * as fs from 'fs';
import * as os from 'os';
import { DisposableStore, MutableDisposable } from '../../../base/common/lifecycle.js';
import { URI } from '../../../base/common/uri.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { localize } from '../../../nls.js';
import { NativeEnvironmentService } from '../../environment/node/environmentService.js';
import { parseArgs, OPTIONS } from '../../environment/node/argv.js';
import { IFileService } from '../../files/common/files.js';
import { getLogLevel, ILogService } from '../../log/common/log.js';
import { LogService } from '../../log/common/logService.js';
import { LoggerService } from '../../log/node/loggerService.js';
import { OtlpEmitterLogger, OtlpLogEmitter } from '../common/otlp/otlpLogEmitter.js';
import product from '../../product/common/product.js';
import { IProductService } from '../../product/common/productService.js';
import { parseShutdownTimeoutArg, shutdownAgentHostBeforeDispose } from './agentHostShutdown.js';
import { flushAgentHostTelemetry } from './agentHostTelemetryService.js';
import { ITelemetryService } from '../../telemetry/common/telemetry.js';
import { createAgentHostRuntime } from './agentHostBootstrap.js';
import { ByokLmBridgeRegistry } from './byokLmBridgeRegistry.js';
import { AgentHostKeepAwake } from './agentHostKeepAwake.js';
import { AgentHostPowerSaveBlocker } from './agentHostPowerSaveBlocker.js';
import { IAgentHostCompletions } from './agentHostCompletions.js';
import { IAgentHostCustomizationEnablementService } from './agentHostCustomizationEnablementService.js';
import { IAgentHostStateManager } from './agentHostStateManager.js';
import { BANG_COMMAND_PREFIX } from './agentHostBangCommand.js';
import { TeenvaAgent } from './teenva/teenvaAgent.js';
import { TeenvaRuntimeLoader } from './teenva/teenvaRuntime.js';
import { IAgentHostProviderService } from './agentHostProviderService.js';
import { AgentModelRefreshScheduler, MODEL_REFRESH_INTERVAL_MS } from './agentModelRefreshScheduler.js';
import { AgentHostRestartRequestedExitCode } from '../common/agentHostProcessExit.js';
import { WebSocketProtocolServer } from './webSocketTransport.js';
import { ProtocolServerHandler } from './protocolServerHandler.js';
import { AgentHostClientFileSystemProvider } from '../common/agentHostClientFileSystemProvider.js';
import { AGENT_CLIENT_SCHEME } from '../common/agentClientUri.js';
import { resolveServerUrls } from './serverUrls.js';
import ErrorTelemetry from '../../telemetry/node/errorTelemetry.js';
import { AgentHostLaunchKind } from '../common/agentHostTelemetry.js';
import { ISessionDataService } from '../common/sessionDataService.js';
import { localProcessPathStyle } from '../common/agentHostPathStyle.js';

/** Log to stderr so messages appear in the terminal alongside the process. */
function log(msg: string): void {
	process.stderr.write(`[AgentHostServer] ${msg}\n`);
}

// ---- Options ----------------------------------------------------------------

const connectionTokenRegex = /^[0-9A-Za-z_-]+$/;

interface IServerOptions {
	readonly port: number;
	readonly host: string | undefined;
	readonly enableMockAgent: boolean;
	/**
	 * How long a graceful shutdown may drain requests, providers and
	 * persistence before the process exits anyway.
	 */
	readonly shutdownTimeoutMs: number;
	readonly quiet: boolean;
	/** Connection token string, or `undefined` when `--without-connection-token`. */
	readonly connectionToken: string | undefined;
}

async function parseServerOptions(): Promise<IServerOptions> {
	const argv = process.argv.slice(2);
	const envPort = parseInt(process.env['VSCODE_AGENT_HOST_PORT'] ?? '8081', 10);
	const portIdx = argv.indexOf('--port');
	const port = portIdx >= 0 ? parseInt(argv[portIdx + 1], 10) : envPort;
	const hostIdx = argv.indexOf('--host');
	const host = hostIdx >= 0 ? argv[hostIdx + 1] : undefined;
	const enableMockAgent = argv.includes('--enable-mock-agent');
	const shutdownTimeout = parseShutdownTimeoutArg(argv);
	if (shutdownTimeout.error !== undefined) {
		log(`Error: ${shutdownTimeout.error}`);
		process.exit(1);
	}
	const shutdownTimeoutMs = shutdownTimeout.timeoutMs;
	const quiet = argv.includes('--quiet');

	// Connection token
	const withoutConnectionToken = argv.includes('--without-connection-token');
	const connectionTokenIdx = argv.indexOf('--connection-token');
	const connectionTokenFileIdx = argv.indexOf('--connection-token-file');
	const rawToken = connectionTokenIdx >= 0 ? argv[connectionTokenIdx + 1] : undefined;
	const tokenFilePath = connectionTokenFileIdx >= 0 ? argv[connectionTokenFileIdx + 1] : undefined;

	let connectionToken: string | undefined;
	if (withoutConnectionToken) {
		if (rawToken !== undefined || tokenFilePath !== undefined) {
			log('Error: --without-connection-token cannot be used with --connection-token or --connection-token-file');
			process.exit(1);
		}
		connectionToken = undefined;
	} else if (tokenFilePath !== undefined) {
		if (rawToken !== undefined) {
			log('Error: --connection-token cannot be used with --connection-token-file');
			process.exit(1);
		}
		try {
			connectionToken = (await fs.promises.readFile(tokenFilePath, 'utf8')).replace(/\r?\n$/, '');
		} catch {
			log(`Error: Unable to read connection token file at '${tokenFilePath}'`);
			process.exit(1);
		}
		if (!connectionTokenRegex.test(connectionToken!)) {
			log(`Error: The connection token in '${tokenFilePath}' does not adhere to the characters 0-9, a-z, A-Z, _, or -.`);
			process.exit(1);
		}
	} else if (rawToken !== undefined) {
		if (!connectionTokenRegex.test(rawToken)) {
			log(`Error: The connection token '${rawToken}' does not adhere to the characters 0-9, a-z, A-Z, _, or -.`);
			process.exit(1);
		}
		connectionToken = rawToken;
	} else {
		// Default: generate a random token (secure by default)
		connectionToken = generateUuid();
	}

	return { port, host, enableMockAgent, shutdownTimeoutMs, quiet, connectionToken };
}

// ---- Main -------------------------------------------------------------------

async function main(): Promise<void> {
	const options = await parseServerOptions();
	const disposables = new DisposableStore();
	const errorTelemetry = disposables.add(new MutableDisposable<ErrorTelemetry>());

	// Services
	const productService: IProductService = { _serviceBrand: undefined, ...product };
	const args = parseArgs(process.argv.slice(2), OPTIONS);
	const environmentService = new NativeEnvironmentService(args, productService);

	// Logging — production logging unless --quiet
	let logService: ILogService;
	let loggerService: LoggerService | undefined;
	// Shared by every ProtocolServerHandler this process spawns. Always
	// created (cost is negligible) so that the OTLP logs channel is
	// available even in `--quiet` mode where there is no file logger.
	const otlpLogEmitter = disposables.add(new OtlpLogEmitter());
	const otlpLogger = disposables.add(new OtlpEmitterLogger(otlpLogEmitter));

	if (options.quiet) {
		logService = disposables.add(new LogService(otlpLogger));
	} else {
		loggerService = new LoggerService(getLogLevel(environmentService), environmentService.logsHome);
		const logger = loggerService.createLogger('agenthost-server', { name: localize('agentHostServer', "Agent Host Server") });
		logService = disposables.add(new LogService(logger, [otlpLogger]));
		log('Starting standalone agent host server');
	}

	logService.info('[AgentHostServer] Starting standalone agent host server');

	if (!options.quiet) {
	}

	// Windows that connect with their own models register here; the agent has no other model on this host.
	const byokBridgeRegistry = new ByokLmBridgeRegistry(true);
	const runtime = await createAgentHostRuntime({
		environmentService,
		productService,
		logService,
		loggerService,
		disableTelemetry: options.quiet,
		transientProxyConfiguration: false,
		hostLaunchKind: AgentHostLaunchKind.VSCodeCLI,
		byok: { kind: 'renderer', bridgeRegistry: byokBridgeRegistry },
	});
	disposables.add(runtime);
	const { agentService, instantiationService } = runtime;
	disposables.add(instantiationService.createInstance(AgentHostKeepAwake, allowOnBattery => new AgentHostPowerSaveBlocker(allowOnBattery, logService)));
	const runtimeServices = instantiationService.invokeFunction(accessor => ({
		fileService: accessor.get(IFileService),
		sessionDataService: accessor.get(ISessionDataService),
		telemetryService: accessor.get(ITelemetryService),
		providerService: accessor.get(IAgentHostProviderService),
		stateManager: accessor.get(IAgentHostStateManager),
		completions: accessor.get(IAgentHostCompletions),
		customizationEnablementService: accessor.get(IAgentHostCustomizationEnablementService),
	}));
	const {
		fileService,
		sessionDataService,
		providerService,
		stateManager,
		completions,
		customizationEnablementService,
	} = runtimeServices;
	errorTelemetry.value = new ErrorTelemetry(runtimeServices.telemetryService);

	// Register agents
	if (!options.quiet) {
		providerService.registerProvider(instantiationService.createInstance(TeenvaAgent, instantiationService.createInstance(TeenvaRuntimeLoader)));
		log('TeenvaAgent registered');
	}

	if (options.enableMockAgent) {
		// Dynamic import to avoid bundling test code in production
		import('../test/node/mockAgent.js').then(({ ScriptedMockAgent }) => {
			providerService.registerProvider(new ScriptedMockAgent());
		}).catch(err => {
			logService.error('[AgentHostServer] Failed to load mock agent', err);
		});
	}

	// Keep every provider's model catalog fresh. Provider-owned refresh
	// triggers (authentication, transport flips, client restarts) are all
	// edge-based, so this periodic tick is the only thing that notices a model
	// added service-side while the host stays up. Owned here, at process
	// lifetime, rather than inside `AgentHostService`: a service that arms a
	// recurring timer in its constructor is one that no faked-timer unit test
	// can ever drain.
	disposables.add(instantiationService.createInstance(AgentModelRefreshScheduler, runtime.agents, runtime.onDidStartTurn, MODEL_REFRESH_INTERVAL_MS));

	// WebSocket server
	const wsServer = disposables.add(await WebSocketProtocolServer.create({
		port: options.port,
		host: options.host,
		connectionTokenValidate: options.connectionToken
			? token => token === options.connectionToken
			: undefined,
	}, logService));


	const clientFileSystemProvider = disposables.add(new AgentHostClientFileSystemProvider());
	disposables.add(fileService.registerProvider(AGENT_CLIENT_SCHEME, clientFileSystemProvider));
	// Wire up protocol handler
	const protocolHandler = disposables.add(instantiationService.createInstance(
		ProtocolServerHandler,
		agentService,
		stateManager,
		wsServer,
		{
			hostLaunchKind: AgentHostLaunchKind.VSCodeCLI,
			environment: { pathStyle: localProcessPathStyle },
			defaultDirectory: URI.file(os.homedir()).toString(),
			completionTriggerCharacters: completions.triggerCharacters,
			terminalCommandPrefix: BANG_COMMAND_PREFIX,
			otlpLogEmitter,
			byokBridgeRegistry,
			requestRestart: () => { void shutdown(AgentHostRestartRequestedExitCode); },
		},
		clientFileSystemProvider,
	));

	// Report ready
	function reportReady(addr: string): void {
		const listeningPort = Number(addr.split(':').pop());
		process.stdout.write(`READY:${listeningPort}\n`);
		agentService.markStartupComplete();

		const urls = resolveServerUrls(options.host, listeningPort);
		const connectionQuery = options.connectionToken ? `?tkn=${encodeURIComponent(options.connectionToken)}` : '';
		for (const url of urls.local) {
			log(`  Local:   ${url}${connectionQuery}`);
			logService.info(`[AgentHostServer] Local:   ${url}`);
		}
		for (const url of urls.network) {
			log(`  Network: ${url}${connectionQuery}`);
			logService.info(`[AgentHostServer] Network: ${url}`);
		}
		if (urls.network.length === 0 && options.host === undefined) {
			log('  Network: use --host to expose');
			logService.info('[AgentHostServer] Network: use --host to expose');
		}
	}

	const address = wsServer.address;
	if (address) {
		reportReady(address);
	} else {
		const interval = setInterval(() => {
			const addr = wsServer.address;
			if (addr) {
				clearInterval(interval);
				reportReady(addr);
			}
		}, 10);
	}

	// Keep alive until stdin closes or signal
	process.stdin.resume();
	process.stdin.on('end', () => { void shutdown(); });
	process.on('SIGTERM', () => { void shutdown(); });
	process.on('SIGINT', () => { void shutdown(); });

	let shuttingDown = false;
	async function shutdown(exitCode = 0): Promise<void> {
		if (shuttingDown) {
			return;
		}
		shuttingDown = true;
		logService.info('[AgentHostServer] Shutting down...');
		// Stop protocol ingress before draining requests so no late action can
		// race provider shutdown or queue persistence after the idle check.
		protocolHandler.dispose();
		wsServer.dispose();
		// Providers such as Claude finish writing their transcripts during
		// shutdown, so drain them before waiting for persistence to go idle.
		// Telemetry is flushed then too, so it includes what providers report while stopping.
		await shutdownAgentHostBeforeDispose(
			() => protocolHandler.whenIdle(),
			() => agentService.shutdown(),
			() => [sessionDataService.whenIdle(), customizationEnablementService.whenIdle(), flushAgentHostTelemetry(runtimeServices.telemetryService, logService)],
			options.shutdownTimeoutMs,
			logService,
		);
		disposables.dispose();
		loggerService?.dispose();
		process.exit(exitCode);
	}
}

main();
