/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Teenva. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { detectPlatform } from '../../../../../teenva-agent/src/platform-info.ts';
import { OperatingSystem } from '../../platform/env/common/envService';
import { hostPlatformForMetadata, terminalPlatformInfo, terminalPlatformNote } from './terminalPlatform';

const env = (OS: OperatingSystem, shell: string, simulation = false) => ({ OS, shell, isSimulation: () => simulation });

describe('terminalPlatform', () => {
	it('uses only the editor service values under test, so snapshots do not depend on the machine', () => {
		expect(terminalPlatformInfo(env(OperatingSystem.Linux, 'zsh'))).toEqual({ platform: 'linux', shell: 'zsh' });
		expect(terminalPlatformInfo(env(OperatingSystem.Windows, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'))).toEqual({ platform: 'windows', shell: 'powershell' });
		expect(terminalPlatformInfo(env(OperatingSystem.Macintosh, '/bin/zsh'))).toEqual({ platform: 'macos', shell: 'zsh' });
	});

	it('merges host detection with the terminal shell when the OS matches (outside tests)', () => {
		const previous = process.env.VITEST;
		delete process.env.VITEST;
		try {
			const os = process.platform === 'darwin' ? OperatingSystem.Macintosh : process.platform === 'win32' ? OperatingSystem.Windows : OperatingSystem.Linux;
			const detected = detectPlatform();
			const info = terminalPlatformInfo(env(os, 'fish'), () => detected);
			expect(info.platform).toBe(detected.platform);
			expect(info.shell).toBe('fish');
			expect(info.arch).toBe(detected.arch);
			// The cached host object is not mutated.
			expect(detectPlatform()).toBe(detected);
			// A simulation never reads the host.
			expect(terminalPlatformInfo(env(os, 'fish', true), () => { throw new Error('not called'); })).toEqual({ platform: info.platform, shell: 'fish' });
			// An OS that differs from the host (for example a remote UI) never mixes host details in.
			const other = os === OperatingSystem.Windows ? OperatingSystem.Linux : OperatingSystem.Windows;
			expect(terminalPlatformInfo(env(other, 'bash'), () => { throw new Error('not called'); }).arch).toBeUndefined();
		} finally {
			if (previous !== undefined) {
				process.env.VITEST = previous;
			}
		}
	});

	it('renders one Terminal platform line, always', () => {
		const note = terminalPlatformNote(env(OperatingSystem.Linux, 'zsh'))!;
		expect(note.startsWith('Terminal platform: Linux, shell zsh')).toBe(true);
		expect(note.match(/Terminal platform:/g)).toHaveLength(1);
		expect(note.split('\n').length).toBeLessThanOrEqual(6);
		expect(hostPlatformForMetadata()).toBe(detectPlatform());
	});
});
