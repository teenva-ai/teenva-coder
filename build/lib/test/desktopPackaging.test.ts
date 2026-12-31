/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { suite, test } from 'node:test';
import { isPackagedDesktopDependency, isPackagedDesktopSource, isPackagedElectronFile } from '../desktopPackaging.ts';

const root = path.resolve(import.meta.dirname, '../../..');

suite('desktopPackaging', () => {
	test('leaves out source maps and the translation files the desktop app does not read', () => {
		const files = [
			'out/main.js',
			'out/main.js.map',
			'out/vs/a.css.map',
			'out/nls.keys.json',
			'out/nls.messages.json',
			'out/nls.messages.js',
			'out/nls.metadata.json',
			'extensions/git/dist/main.mjs.map',
			'extensions/git/package.json',
		];
		assert.deepStrictEqual(files.filter(isPackagedDesktopSource), [
			'out/main.js',
			'out/nls.keys.json',
			'out/nls.messages.json',
			'extensions/git/package.json',
		]);
	});

	test('leaves out dependency files the desktop app does not load', () => {
		const files = [
			'node_modules/@xterm/xterm/lib/xterm.mjs',
			'node_modules/@xterm/xterm/lib/xterm.mjs.map',
			'node_modules/tar/dist/esm/index.d.ts.map',
			'node_modules/@vscode/codicons/dist/codicon.ttf',
			'node_modules/@microsoft/1ds-core-js/bundle/ms.core.min.js',
			'node_modules/@microsoft/dev-tunnels-ssh/package.json',
			'node_modules/playwright-core/lib/coreBundle.js',
			'node_modules/playwright-core/lib/vite/traceViewer/index.html',
			'node_modules/katex/package.json',
			'node_modules/katex/LICENSE',
			'node_modules/katex/dist/katex.min.js',
			'node_modules/katex/dist/katex.min.css',
			'node_modules/katex/dist/katex.mjs',
			'node_modules/katex/dist/fonts/KaTeX_Main-Regular.woff2',
			'node_modules/katex/dist/fonts/KaTeX_Main-Regular.woff',
			'node_modules/katex/node_modules/commander/index.js',
		];
		assert.deepStrictEqual(files.filter(file => isPackagedDesktopDependency(file, false)), [
			'node_modules/@xterm/xterm/lib/xterm.mjs',
			'node_modules/@microsoft/dev-tunnels-ssh/package.json',
			'node_modules/playwright-core/lib/coreBundle.js',
			'node_modules/katex/package.json',
			'node_modules/katex/LICENSE',
			'node_modules/katex/dist/katex.min.js',
			'node_modules/katex/dist/katex.min.css',
			'node_modules/katex/dist/fonts/KaTeX_Main-Regular.woff2',
		]);
	});

	test('keeps the telemetry packages when the product enables telemetry', () => {
		assert.strictEqual(isPackagedDesktopDependency('node_modules/@microsoft/1ds-core-js/bundle/ms.core.min.js', true), true);
	});

	test('keeps every KaTeX file the app loads', () => {
		const source = fs.readFileSync(path.join(root, 'src/vs/workbench/contrib/markdown/browser/markedKatexSupport.ts'), 'utf8');
		const loaded = [...source.matchAll(/'katex', '([^']+)'/g)].map(match => match[1]);
		assert.ok(loaded.length > 0);
		for (const file of loaded) {
			assert.ok(isPackagedDesktopDependency(`node_modules/katex/${file}`, false), file);
		}
	});

	test('keeps only the English interface text of Electron', () => {
		const app = 'Teenva Coder.app/Contents';
		const framework = `${app}/Frameworks/Electron Framework.framework/Versions/A/Resources`;
		const files = [
			'resources.pak',
			'locales',
			'locales/en-US.pak',
			'locales/en-GB.pak',
			'locales/de.pak',
			'resources/app/extensions/x/locales/de.pak',
			`${framework}/en.lproj`,
			`${framework}/en.lproj/locale.pak`,
			`${framework}/en_GB.lproj/locale.pak`,
			`${framework}/de.lproj`,
			`${framework}/de.lproj/locale.pak`,
			`${app}/Resources/en.lproj`,
			`${app}/Resources/fr.lproj`,
			`${app}/Resources/app/extensions/x/fr.lproj/a`,
		];
		assert.deepStrictEqual(files.filter(isPackagedElectronFile), [
			'resources.pak',
			'locales',
			'locales/en-US.pak',
			'resources/app/extensions/x/locales/de.pak',
			`${framework}/en.lproj`,
			`${framework}/en.lproj/locale.pak`,
			`${app}/Resources/en.lproj`,
			`${app}/Resources/app/extensions/x/fr.lproj/a`,
		]);
	});
});
