/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Teenva. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { detectPlatform, platformNote, shellKind, type PlatformInfo } from '../../../../../teenva-agent/src/platform-info.ts';
import { IEnvService, OperatingSystem } from '../../platform/env/common/envService';

/**
 * The platform the user's terminal runs on, for the model prompt and the request metadata.
 *
 * This runs in the extension host, which is the machine where the terminal runs. For a remote or
 * SSH window that is the remote machine, not the UI machine.
 *
 * The editor service is the authority for the OS and the terminal shell. The host is read only for
 * what the service does not know (distro, version, architecture, package manager, WSL), and only
 * when it is the same OS. Unit tests and simulations get the service values alone, so prompt
 * snapshots do not depend on the machine that runs them.
 */
export function terminalPlatformInfo(envService: Pick<IEnvService, 'OS' | 'shell' | 'isSimulation'>, detect: typeof detectPlatform = detectPlatform): PlatformInfo {
	const platform = envService.OS === OperatingSystem.Macintosh ? 'macos' : envService.OS === OperatingSystem.Windows ? 'windows' : 'linux';
	const shell = shellKind(envService.shell);
	const hostPlatform = process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : process.platform === 'linux' ? 'linux' : undefined;
	if (hostPlatform === platform && !envService.isSimulation() && !process.env.VITEST) {
		const info = detect();
		// `detectPlatform()` is cached per process, so the shell is applied to a copy.
		return shell ? { ...info, shell } : { ...info };
	}
	return { platform, shell };
}

/** The `Terminal platform:` block. Always on. */
export function terminalPlatformNote(envService: Pick<IEnvService, 'OS' | 'shell' | 'isSimulation'>): string {
	return platformNote(terminalPlatformInfo(envService));
}

/** The platform for the request metadata of the Teenva model path. Cached per process. */
export function hostPlatformForMetadata(): PlatformInfo {
	return detectPlatform();
}
