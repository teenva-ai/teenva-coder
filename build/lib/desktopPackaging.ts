/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Files that the desktop app does not need at runtime. The server and web builds keep their own rules.

const sourceMap = /\.(?:[cm]?[jt]s|css)\.map$/;

/** `@microsoft/1ds-*` and the packages that only they depend on. */
const telemetryPackages = new Set([
	'@microsoft/1ds-core-js',
	'@microsoft/1ds-post-js',
	'@microsoft/applicationinsights-core-js',
	'@microsoft/applicationinsights-shims',
	'@microsoft/dynamicproto-js',
]);

/**
 * Whether the desktop app ships the bundled or extension file at `relativePath` (with `/` separators,
 * for example `out/main.js`).
 */
export function isPackagedDesktopSource(relativePath: string): boolean {
	if (sourceMap.test(relativePath)) {
		return false;
	}
	// The desktop app reads `nls.messages.json` and `nls.keys.json`. These two serve the
	// translation export and the web client.
	return relativePath !== 'out/nls.metadata.json' && relativePath !== 'out/nls.messages.js';
}

/**
 * Whether the desktop app ships the dependency file at `relativePath` (with `/` separators,
 * for example `node_modules/katex/package.json`).
 */
export function isPackagedDesktopDependency(relativePath: string, telemetryEnabled: boolean): boolean {
	if (sourceMap.test(relativePath)) {
		return false;
	}
	const match = /^node_modules\/((?:@[^/]+\/)?[^/]+)\/(.+)$/.exec(relativePath);
	if (!match) {
		return true;
	}
	const [, name, file] = match;
	if (!telemetryEnabled && telemetryPackages.has(name)) {
		return false;
	}
	switch (name) {
		case '@vscode/codicons':
			// The build copies the font into `src`.
			return false;
		case 'playwright-core':
			// Screens of the trace viewer, recorder, dashboard and HTML report.
			return !file.startsWith('lib/vite/');
		case 'katex':
			// `markedKatexSupport.ts` loads these two files, and Chromium picks the woff2 fonts.
			return file === 'package.json' || file === 'LICENSE' || file === 'dist/katex.min.js' || file === 'dist/katex.min.css'
				|| /^dist\/fonts\/[^/]+\.woff2$/.test(file);
		default:
			return true;
	}
}

/**
 * Whether the desktop app ships the file at `relativePath` (with `/` separators) of the packaged
 * app, for example `locales/de.pak`. Electron's own interface text ships in English only.
 */
export function isPackagedElectronFile(relativePath: string): boolean {
	const locale = /^locales\/([^/]+)\.pak$/.exec(relativePath);
	if (locale) {
		return locale[1] === 'en-US';
	}
	// macOS: the language files are in the framework, and markers for them sit beside the app.
	const lproj = /^[^/]+\.app\/Contents\/(?:Frameworks\/Electron Framework\.framework\/Versions\/[^/]+\/)?Resources\/([^/]+)\.lproj(?:\/|$)/.exec(relativePath);
	return !lproj || /^en(?:_[A-Z]{4,})?$/.test(lproj[1]);
}
