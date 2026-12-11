/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ThemeConfiguration } from './theme.contribution.js';

/**
 * Teenva Coder Dark Theme Configuration
 */
export const TEENVACODER_DARK_THEME: ThemeConfiguration = {
	name: 'Teenva Coder Dark',
	type: 'dark',
	colors: {
		'editor.background': '#0d1117',
		'editor.foreground': '#c9d1d9',
		'editorCursor.foreground': '#58a6ff',
		'editorLineNumber.foreground': '#8b949e',
		'textLink.foreground': '#58a6ff',
		'statusBar.background': '#0d1117',
		'sidebar.background': '#0d1117',
		'titleBar.activeBackground': '#0d1117'
	},
	tokenColors: [
		{ name: 'Comment', scope: ['comment'], settings: { foreground: '#8b949e', fontStyle: 'italic' } },
		{ name: 'String', scope: ['string'], settings: { foreground: '#a5d6ff } },
		{ name: 'Keyword', scope: ['keyword', 'storage.type'], settings: { foreground: '#ff7b72' } },
		{ name: 'Function', scope: ['entity.name.function', 'support.function'], settings: { foreground: '#d2a8ff } },
		{ name: 'Class', scope: ['entity.name.type'], settings: { foreground: '#7ee787' } },
		{ name: 'Variable', scope: ['variable'], settings: { foreground: '#f0883e } },
		{ name: 'Number', scope: ['constant.numeric'], settings: { foreground: '#a5d6ff } },
		{ name: 'Import', scope: ['entity.name.import'], settings: { foreground: '#79c0ff } },
		{ name: 'Operator', scope: ['keyword.operator'], settings: { foreground: '#f2cc60' } }
	]
};

/**
 * Teenva Coder Light Theme Configuration
 */
export const TEENVACODER_LIGHT_THEME: ThemeConfiguration = {
	name: 'Teenva Coder Light',
	type: 'light',
	colors: {
		'editor.background': '#ffffff',
		'editor.foreground': '#24292f',
		'editorCursor.foreground': '#0969da',
		'editorLineNumber.foreground': '#57606a',
		'textLink.foreground': '#0969da',
		'statusBar.background': '#f6f8fa',
		'sidebar.background': '#f6f8fa',
		'titleBar.activeBackground': '#f6f8fa'
	},
	tokenColors: [
		{ name: 'Comment', scope: ['comment'], settings: { foreground: '#6a737d, fontStyle: italic' } },
		{ name: 'String', scope: ['string'], settings: { foreground: '#0a3069 } },
		{ name: 'Keyword', scope: ['keyword', 'storage.type'], settings: { foreground: '#cf222e } },
		{ name: 'Function', scope: ['entity.name.function', 'support.function'], settings: { foreground: '#8250df } },
		{ name: 'Class', scope: ['entity.name.type'], settings: { foreground: '#1a7f37 } },
		{ name: 'Variable', scope: ['variable'], settings: { foreground: '#953800 } },
		{ name: 'Number', scope: ['constant.numeric'], settings: { foreground: '#0a3069 } },
		{ name: 'Import', scope: ['entity.name.import'], settings: { foreground: '#0a3069 } },
		{ name: 'Operator', scope: ['keyword.operator'], settings: { foreground: '#735c0f } }
	]
};
