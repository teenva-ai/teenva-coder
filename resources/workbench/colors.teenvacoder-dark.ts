/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ThemeColor } from './core.js';

/**
 * Teenva Coder Dark Theme Colors
 */
export const TEENVACODER_DARK_COLORS = {
	// Base colors
	'editor.background': '#0d1117',
	'editor.foreground': '#c9d1d9',
	'editorLineNumber.foreground': '#8b949e',
	'editorCursor.foreground': '#58a6ff',
	'editor.selectionBackground': '#264f78',
	'editor.inactiveSelectionBackground': '#264f7844',

	// Accent colors (Teenva brand)
	'teenvacoder.accent': '#0a84ff',
	'teenvacoder.primary': '#58a6ff',
	'teenvacoder.secondary': '#6c757d',

	// UI colors
	'button.background': '#238636',
	'button.foreground': '#ffffff',
	'button.hoverBackground': '#2ea043',

	'selection.background': '#0349b4',

	'textLink.foreground': '#58a6ff',
	'textLink.activeForeground': '#76e3ff',

	// Status bar
	'statusBar.background': '#161b22',
	'statusBar.foreground': '#c9d1d9',
	'statusBarItem.remoteBackground': '#0a84ff',

	// Activity bar
	'activityBar.background': '#0d1117',
	'activityBar.foreground': '#ffffff',
	'activityBarBadge.background': '#0a84ff',

	// Title bar
	'titleBar.activeBackground': '#161b22',
	'titleBar.activeForeground': '#c9d1d9',
	'titleBar.inactiveBackground': '#0d1117',
	'titleBar.inactiveForeground': '#8b949e',

	// Menubar
	'menubar.selectionForeground': '#ffffff',
	'menubar.selectionBackground': '#1f6feb',

	// Sidebar
	'sidebar.background': '#0d1117',
	'sidebar.foreground': '#c9d1d9',
	'sidebarTitle.foreground': '#ffffff',

	// Editor groups
	'editorGroupHeader.tabsBackground': '#0d1117',
	'tab.activeBackground': '#0d1117',
	'tab.activeForeground': '#ffffff',
	'tab.inactiveBackground': '#161b22',
	'tab.hoverBackground': '#1f6feb',

	// Tabs border
	'tab.activeBorder': '#58a6ff',

	// Welcome page
	'welcomePage.background': '#0d1117',
	'walkThrough.embeddedEditorBackground': '#161b22',

	// Input
	'input.background': '#161b22',
	'input.foreground': '#c9d1d9',
	'input.border': '#30363d',

	// Scrollbar
	'scrollbarSlider.background': '#6e768166',
	'scrollbarSlider.hoverBackground': '#6e7681aa',
	'scrollbarSlider.activeBackground': '#6e7681dd',

	// Error and warning indicators
	'errorForeground': '#f85149',
	'warning.foreground': '#d29922',

	// Diff editor
	'diffEditor.insertedTextBackground': '#3fb95033',
	'diffEditor.removedTextBackground': '#f8514933'
} as Record<string, string>;

/**
 * Teenva Coder Light Theme Colors
 */
export const TEENVACODER_LIGHT_COLORS = {
	// Base colors
	'editor.background': '#ffffff',
	'editor.foreground': '#0e1117',
	'editorLineNumber.foreground': '#57606a',
	'editorCursor.foreground': '#0349b4',
	'editor.selectionBackground': '#c8d5fa',
	'editor.inactiveSelectionBackground': '#c8d5fa66',

	// Accent colors (Teenva brand)
	'teenvacoder.accent': '#0366d6',
	'teenvacoder.primary': '#0969da',
	'teenvacoder.secondary': '#57606a',

	// UI colors
	'button.background': '#1a7f37',
	'button.foreground': '#ffffff',
	'button.hoverBackground': '#249c46',

	'selection.background': '#0366d6',

	'textLink.foreground': '#0969da',
	'textLink.activeForeground': '#1578ff',

	// Status bar
	'statusBar.background': '#f6f8fa',
	'statusBar.foreground': '#24292f',
	'statusBarItem.remoteBackground': '#0366d6',

	// Activity bar
	'activityBar.background': '#f6f8fa',
	'activityBar.foreground': '#24292f',
	'activityBarBadge.background': '#0366d6',

	// Title bar
	'titleBar.activeBackground': '#f6f8fa',
	'titleBar.activeForeground': '#24292f',
	'titleBar.inactiveBackground': '#fafbfc',
	'titleBar.inactiveForeground': '#57606a',

	// Menubar
	'menubar.selectionForeground': '#24292f',
	'menubar.selectionBackground': '#deb8ff15',

	// Sidebar
	'sidebar.background': '#f6f8fa',
	'sidebar.foreground': '#24292f',
	'sidebarTitle.foreground': '#24292f',

	// Editor groups
	'editorGroupHeader.tabsBackground': '#fafbfc',
	'tab.activeBackground': '#ffffff',
	'tab.activeForeground': '#24292f',
	'tab.inactiveBackground': '#f6f8fa',
	'tab.hoverBackground': '#deb8ff15',

	// Tabs border
	'tab.activeBorder': '#0366d6',

	// Welcome page
	'welcomePage.background': '#ffffff',
	'walkThrough.embeddedEditorBackground': '#fafbfc',

	// Input
	'input.background': '#ffffff',
	'input.foreground': '#24292f',
	'input.border': '#d0d7de',

	// Scrollbar
	'scrollbarSlider.background': '#8c959f66',
	'scrollbarSlider.hoverBackground': '#8c959faa',
	'scrollbarSlider.activeBackground': '#8c959bdd',

	// Error and warning indicators
	'errorForeground': '#d1242f',
	'warning.foreground': '#b08200',

	// Diff editor
	'diffEditor.insertedTextBackground': '#34d39933',
	'diffEditor.removedTextBackground': '#fa727e33'
} as Record<string, string>;
