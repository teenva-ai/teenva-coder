/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { refineServiceDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { Event } from '../../../../base/common/event.js';
import { Color } from '../../../../base/common/color.js';
import { IColorTheme, IThemeService, IFileIconTheme, IProductIconTheme } from '../../../../platform/theme/common/themeService.js';
import { ConfigurationTarget } from '../../../../platform/configuration/common/configuration.js';
import { isBoolean, isString } from '../../../../base/common/types.js';
import { IconContribution, IconDefinition } from '../../../../platform/theme/common/iconRegistry.js';
import { ColorScheme, ThemeTypeSelector } from '../../../../platform/theme/common/theme.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';

export const IWorkbenchThemeService = refineServiceDecorator<IThemeService, IWorkbenchThemeService>(IThemeService);

export const THEME_SCOPE_OPEN_PAREN = '[';
export const THEME_SCOPE_CLOSE_PAREN = ']';
export const THEME_SCOPE_WILDCARD = '*';

export const themeScopeRegex = /\[(.+?)\]/g;

export enum ThemeSettings {
	COLOR_THEME = 'workbench.colorTheme',
	FILE_ICON_THEME = 'workbench.iconTheme',
	PRODUCT_ICON_THEME = 'workbench.productIconTheme',
	COLOR_CUSTOMIZATIONS = 'workbench.colorCustomizations',
	TOKEN_COLOR_CUSTOMIZATIONS = 'editor.tokenColorCustomizations',
	SEMANTIC_TOKEN_COLOR_CUSTOMIZATIONS = 'editor.semanticTokenColorCustomizations',

	PREFERRED_DARK_THEME = 'workbench.preferredDarkColorTheme',
	PREFERRED_LIGHT_THEME = 'workbench.preferredLightColorTheme',
	PREFERRED_HC_DARK_THEME = 'workbench.preferredHighContrastColorTheme', /* id kept for compatibility reasons */
	PREFERRED_HC_LIGHT_THEME = 'workbench.preferredHighContrastLightColorTheme',
	DETECT_COLOR_SCHEME = 'window.autoDetectColorScheme',
	DETECT_HC = 'window.autoDetectHighContrast',

	SYSTEM_COLOR_THEME = 'window.systemColorTheme'
}

export namespace ThemeSettingDefaults {
	export const COLOR_THEME_DARK = 'Dark 2026';
	export const COLOR_THEME_LIGHT = 'Light 2026';
	export const COLOR_THEME_HC_DARK = 'Default High Contrast';
	export const COLOR_THEME_HC_LIGHT = 'Default High Contrast Light';

	export const FILE_ICON_THEME = 'vs-seti';
	export const PRODUCT_ICON_THEME = 'Default';
}

/**
 * Migrates legacy theme settings IDs to their current equivalents.
 * Theme IDs were simplified: "Default" prefix was removed from built-in themes,
 * and "Experimental" prefix was replaced when VS Code themes became GA.
 */
export function migrateThemeSettingsId(settingsId: string): string {
	switch (settingsId) {
		case 'Default Dark Modern': return 'Dark Modern';
		case 'Default Light Modern': return 'Light Modern';
		case 'Default Dark+': return 'Dark+';
		case 'Default Light+': return 'Light+';
		case 'Experimental Dark':
		case 'VS Code Dark':
			return ThemeSettingDefaults.COLOR_THEME_DARK;
		case 'Experimental Light':
		case 'VS Code Light':
			return ThemeSettingDefaults.COLOR_THEME_LIGHT;
	}
	return settingsId;
}

export const COLOR_THEME_DARK_INITIAL_COLORS = {
	'actionBar.toggledBackground': '#383a49',
	'activityBar.activeBorder': '#ECEDEF',
	'activityBar.background': '#0C0C0E',
	'activityBar.border': '#2A2A2E',
	'activityBar.foreground': '#ECEDEF',
	'activityBar.inactiveForeground': '#8E8E93',
	'activityBarBadge.background': '#F4F4F5',
	'activityBarBadge.foreground': '#111113',
	'badge.background': '#2A2A2E',
	'badge.foreground': '#ECEDEF',
	'button.background': '#E4E4E6',
	'button.border': '#2A2A2E',
	'button.foreground': '#111113',
	'button.hoverBackground': '#D4D4D6',
	'button.secondaryBackground': '#1C1C1F',
	'button.secondaryForeground': '#ECEDEF',
	'button.secondaryHoverBackground': '#2A2A2E',
	'chat.slashCommandBackground': '#FFFFFF18',
	'chat.slashCommandForeground': '#ECEDEF',
	'chat.editedFileForeground': '#E2C08D',
	'checkbox.background': '#1C1C1F',
	'checkbox.border': '#2A2A2E',
	'debugToolBar.background': '#0C0C0E',
	'descriptionForeground': '#8E8E93',
	'dropdown.background': '#1C1C1F',
	'dropdown.border': '#2A2A2E',
	'dropdown.foreground': '#ECEDEF',
	'dropdown.listBackground': '#1C1C1F',
	'editor.background': '#141416',
	'editor.findMatchBackground': '#9E6A03',
	'editor.foreground': '#ECEDEF',
	'editor.inactiveSelectionBackground': '#FFFFFF18',
	'editor.selectionHighlightBackground': '#FFFFFF14',
	'editorGroup.border': '#2A2A2E',
	'editorGroupHeader.tabsBackground': '#0C0C0E',
	'editorGroupHeader.tabsBorder': '#2A2A2E',
	'editorGutter.addedBackground': '#2EA043',
	'editorGutter.deletedBackground': '#F85149',
	'editorGutter.modifiedBackground': '#E2C08D',
	'editorIndentGuide.activeBackground1': '#8E8E93',
	'editorIndentGuide.background1': '#2A2A2E',
	'editorLineNumber.activeForeground': '#ECEDEF',
	'editorLineNumber.foreground': '#8E8E93',
	'editorOverviewRuler.border': '#2A2A2E',
	'editorWidget.background': '#1C1C1F',
	'errorForeground': '#F85149',
	'focusBorder': '#F4F4F5',
	'foreground': '#ECEDEF',
	'icon.foreground': '#ECEDEF',
	'input.background': '#1C1C1F',
	'input.border': '#2A2A2E',
	'input.foreground': '#ECEDEF',
	'input.placeholderForeground': '#8E8E93',
	'inputOption.activeBackground': '#FFFFFF22',
	'inputOption.activeBorder': '#F4F4F5',
	'keybindingLabel.foreground': '#ECEDEF',
	'list.activeSelectionIconForeground': '#ECEDEF',
	'list.dropBackground': '#FFFFFF18',
	'menu.background': '#1C1C1F',
	'menu.border': '#2A2A2E',
	'menu.foreground': '#ECEDEF',
	'menu.selectionBackground': '#FFFFFF22',
	'menu.separatorBackground': '#2A2A2E',
	'notificationCenterHeader.background': '#1C1C1F',
	'notificationCenterHeader.foreground': '#ECEDEF',
	'notifications.background': '#1C1C1F',
	'notifications.border': '#2A2A2E',
	'notifications.foreground': '#ECEDEF',
	'panel.background': '#0C0C0E',
	'panel.border': '#2A2A2E',
	'panelInput.border': '#2A2A2E',
	'panelTitle.activeBorder': '#F4F4F5',
	'panelTitle.activeForeground': '#ECEDEF',
	'panelTitle.inactiveForeground': '#8E8E93',
	'peekViewEditor.background': '#141416',
	'peekViewEditor.matchHighlightBackground': '#BB800966',
	'peekViewResult.background': '#0C0C0E',
	'peekViewResult.matchHighlightBackground': '#BB800966',
	'pickerGroup.border': '#2A2A2E',
	'ports.iconRunningProcessForeground': '#369432',
	'progressBar.background': '#F4F4F5',
	'quickInput.background': '#1C1C1F',
	'quickInput.foreground': '#ECEDEF',
	'settings.dropdownBackground': '#1C1C1F',
	'settings.dropdownBorder': '#2A2A2E',
	'settings.headerForeground': '#ECEDEF',
	'settings.modifiedItemIndicator': '#BB800966',
	'sideBar.background': '#0C0C0E',
	'sideBar.border': '#2A2A2E',
	'sideBar.foreground': '#ECEDEF',
	'sideBarSectionHeader.background': '#0C0C0E',
	'sideBarSectionHeader.border': '#2A2A2E',
	'sideBarSectionHeader.foreground': '#ECEDEF',
	'sideBarTitle.foreground': '#ECEDEF',
	'statusBar.background': '#0C0C0E',
	'statusBar.border': '#2A2A2E',
	'statusBar.debuggingBackground': '#2A2A30',
	'statusBar.debuggingForeground': '#F4F4F5',
	'statusBar.focusBorder': '#F4F4F5',
	'statusBar.foreground': '#8E8E93',
	'statusBar.noFolderBackground': '#0C0C0E',
	'statusBarItem.focusBorder': '#F4F4F5',
	'statusBarItem.prominentBackground': '#2A2A2E',
	'statusBarItem.remoteBackground': '#2A2A30',
	'statusBarItem.remoteForeground': '#F4F4F5',
	'tab.activeBackground': '#141416',
	'tab.activeBorder': '#141416',
	'tab.activeBorderTop': '#F4F4F5',
	'tab.activeForeground': '#ECEDEF',
	'tab.border': '#2A2A2E',
	'tab.hoverBackground': '#141416',
	'tab.inactiveBackground': '#0C0C0E',
	'tab.inactiveForeground': '#8E8E93',
	'tab.lastPinnedBorder': '#2A2A2E',
	'tab.selectedBackground': '#1C1C1F',
	'tab.selectedBorderTop': '#F4F4F5',
	'tab.selectedForeground': '#ECEDEF',
	'tab.unfocusedActiveBorder': '#141416',
	'tab.unfocusedActiveBorderTop': '#2A2A2E',
	'tab.unfocusedHoverBackground': '#141416',
	'terminal.foreground': '#ECEDEF',
	'terminal.inactiveSelectionBackground': '#FFFFFF18',
	'terminal.tab.activeBorder': '#F4F4F5',
	'textBlockQuote.background': '#1C1C1F',
	'textBlockQuote.border': '#2A2A2E',
	'textCodeBlock.background': '#1C1C1F',
	'textLink.activeForeground': '#F4F4F5',
	'textLink.foreground': '#F4F4F5',
	'textPreformat.background': '#1C1C1F',
	'textPreformat.foreground': '#8E8E93',
	'textSeparator.foreground': '#2A2A2E',
	'titleBar.activeBackground': '#0C0C0E',
	'titleBar.activeForeground': '#8E8E93',
	'titleBar.border': '#2A2A2E',
	'titleBar.inactiveBackground': '#0C0C0E',
	'titleBar.inactiveForeground': '#8E8E93',
	'welcomePage.progress.foreground': '#F4F4F5',
	'welcomePage.tileBackground': '#1C1C1F',
	'widget.border': '#2A2A2E'
};

export const COLOR_THEME_LIGHT_INITIAL_COLORS = {
	'actionBar.toggledBackground': '#DDD9D0',
	'activityBar.activeBorder': '#1A1A1A',
	'activityBar.background': '#EFEDE8',
	'activityBar.border': '#DDD9D0',
	'activityBar.foreground': '#1A1A1A',
	'activityBar.inactiveForeground': '#606060',
	'activityBarBadge.background': '#1A1A1A',
	'activityBarBadge.foreground': '#F6F5F2',
	'badge.background': '#DDD9D0',
	'badge.foreground': '#1A1A1A',
	'button.background': '#1A1A1A',
	'button.border': '#DDD9D0',
	'button.foreground': '#F6F5F2',
	'button.hoverBackground': '#2A2A2A',
	'button.secondaryBackground': '#EFEDE8',
	'button.secondaryForeground': '#1A1A1A',
	'button.secondaryHoverBackground': '#DDD9D0',
	'chat.slashCommandBackground': '#1A1A1A12',
	'chat.slashCommandForeground': '#1A1A1A',
	'chat.editedFileForeground': '#895503',
	'checkbox.background': '#F6F5F2',
	'checkbox.border': '#DDD9D0',
	'descriptionForeground': '#606060',
	'diffEditor.unchangedRegionBackground': '#EFEDE8',
	'dropdown.background': '#F6F5F2',
	'dropdown.border': '#DDD9D0',
	'dropdown.foreground': '#1A1A1A',
	'dropdown.listBackground': '#F6F5F2',
	'editor.background': '#F6F5F2',
	'editor.foreground': '#1A1A1A',
	'editor.inactiveSelectionBackground': '#00000014',
	'editor.selectionHighlightBackground': '#00000018',
	'editorGroup.border': '#DDD9D0',
	'editorGroupHeader.tabsBackground': '#EFEDE8',
	'editorGroupHeader.tabsBorder': '#DDD9D0',
	'editorGutter.addedBackground': '#2EA043',
	'editorGutter.deletedBackground': '#F85149',
	'editorGutter.modifiedBackground': '#895503',
	'editorIndentGuide.activeBackground1': '#606060',
	'editorIndentGuide.background1': '#DDD9D0',
	'editorLineNumber.activeForeground': '#1A1A1A',
	'editorLineNumber.foreground': '#606060',
	'editorOverviewRuler.border': '#DDD9D0',
	'editorSuggestWidget.background': '#F6F5F2',
	'editorWidget.background': '#F6F5F2',
	'errorForeground': '#F85149',
	'focusBorder': '#1A1A1A',
	'foreground': '#1A1A1A',
	'icon.foreground': '#1A1A1A',
	'input.background': '#F6F5F2',
	'input.border': '#DDD9D0',
	'input.foreground': '#1A1A1A',
	'input.placeholderForeground': '#767676',
	'inputOption.activeBackground': '#00000014',
	'inputOption.activeBorder': '#1A1A1A',
	'inputOption.activeForeground': '#1A1A1A',
	'keybindingLabel.foreground': '#1A1A1A',
	'list.activeSelectionBackground': '#00000018',
	'list.activeSelectionForeground': '#1A1A1A',
	'list.activeSelectionIconForeground': '#1A1A1A',
	'list.focusAndSelectionOutline': '#1A1A1A',
	'list.hoverBackground': '#0000000F',
	'menu.border': '#DDD9D0',
	'menu.selectionBackground': '#00000014',
	'menu.selectionForeground': '#1A1A1A',
	'notebook.cellBorderColor': '#DDD9D0',
	'notebook.selectedCellBackground': '#00000014',
	'notificationCenterHeader.background': '#EFEDE8',
	'notificationCenterHeader.foreground': '#1A1A1A',
	'notifications.background': '#F6F5F2',
	'notifications.border': '#DDD9D0',
	'notifications.foreground': '#1A1A1A',
	'panel.background': '#EFEDE8',
	'panel.border': '#DDD9D0',
	'panelInput.border': '#DDD9D0',
	'panelTitle.activeBorder': '#1A1A1A',
	'panelTitle.activeForeground': '#1A1A1A',
	'panelTitle.inactiveForeground': '#606060',
	'peekViewEditor.matchHighlightBackground': '#BB800966',
	'peekViewResult.background': '#F6F5F2',
	'peekViewResult.matchHighlightBackground': '#BB800966',
	'pickerGroup.border': '#DDD9D0',
	'pickerGroup.foreground': '#606060',
	'ports.iconRunningProcessForeground': '#369432',
	'progressBar.background': '#1A1A1A',
	'quickInput.background': '#F6F5F2',
	'quickInput.foreground': '#1A1A1A',
	'searchEditor.textInputBorder': '#DDD9D0',
	'settings.dropdownBackground': '#F6F5F2',
	'settings.dropdownBorder': '#DDD9D0',
	'settings.headerForeground': '#1A1A1A',
	'settings.modifiedItemIndicator': '#BB800966',
	'settings.numberInputBorder': '#DDD9D0',
	'settings.textInputBorder': '#DDD9D0',
	'sideBar.background': '#EFEDE8',
	'sideBar.border': '#DDD9D0',
	'sideBar.foreground': '#1A1A1A',
	'sideBarSectionHeader.background': '#EFEDE8',
	'sideBarSectionHeader.border': '#DDD9D0',
	'sideBarSectionHeader.foreground': '#1A1A1A',
	'sideBarTitle.foreground': '#1A1A1A',
	'statusBar.background': '#EFEDE8',
	'statusBar.border': '#DDD9D0',
	'statusBar.debuggingBackground': '#1A1A1A',
	'statusBar.debuggingForeground': '#F6F5F2',
	'statusBar.focusBorder': '#1A1A1A',
	'statusBar.foreground': '#606060',
	'statusBar.noFolderBackground': '#EFEDE8',
	'statusBarItem.compactHoverBackground': '#DDD9D0',
	'statusBarItem.errorBackground': '#C72E0F',
	'statusBarItem.focusBorder': '#1A1A1A',
	'statusBarItem.hoverBackground': '#DDD9D080',
	'statusBarItem.prominentBackground': '#DDD9D0',
	'statusBarItem.remoteBackground': '#1A1A1A',
	'statusBarItem.remoteForeground': '#F6F5F2',
	'tab.activeBackground': '#F6F5F2',
	'tab.activeBorder': '#F6F5F2',
	'tab.activeBorderTop': '#1A1A1A',
	'tab.activeForeground': '#1A1A1A',
	'tab.border': '#DDD9D0',
	'tab.hoverBackground': '#F6F5F2',
	'tab.inactiveBackground': '#EFEDE8',
	'tab.inactiveForeground': '#606060',
	'tab.lastPinnedBorder': '#DDD9D0',
	'tab.selectedBackground': '#EFEDE8',
	'tab.selectedBorderTop': '#1A1A1A',
	'tab.selectedForeground': '#1A1A1A',
	'tab.unfocusedActiveBorder': '#F6F5F2',
	'tab.unfocusedActiveBorderTop': '#DDD9D0',
	'tab.unfocusedHoverBackground': '#EFEDE8',
	'terminal.foreground': '#1A1A1A',
	'terminal.inactiveSelectionBackground': '#00000014',
	'terminal.tab.activeBorder': '#1A1A1A',
	'terminalCursor.foreground': '#1A1A1A',
	'textBlockQuote.background': '#EFEDE8',
	'textBlockQuote.border': '#DDD9D0',
	'textCodeBlock.background': '#EFEDE8',
	'textLink.activeForeground': '#1A1A1A',
	'textLink.foreground': '#1A1A1A',
	'textPreformat.background': '#0000000F',
	'textPreformat.foreground': '#1A1A1A',
	'textSeparator.foreground': '#DDD9D0',
	'titleBar.activeBackground': '#EFEDE8',
	'titleBar.activeForeground': '#606060',
	'titleBar.border': '#DDD9D0',
	'titleBar.inactiveBackground': '#EFEDE8',
	'titleBar.inactiveForeground': '#606060',
	'welcomePage.tileBackground': '#EFEDE8',
	'widget.border': '#DDD9D0'
};

export interface IWorkbenchTheme {
	readonly id: string;
	readonly label: string;
	readonly extensionData?: ExtensionData;
	readonly description?: string;
	readonly settingsId: string | null;
}

export interface IWorkbenchColorTheme extends IWorkbenchTheme, IColorTheme {
	readonly settingsId: string;
	readonly tokenColors: ITextMateThemingRule[];
}

export interface IColorMap {
	[id: string]: Color;
}

export interface IWorkbenchFileIconTheme extends IWorkbenchTheme, IFileIconTheme {
}

export interface IWorkbenchProductIconTheme extends IWorkbenchTheme, IProductIconTheme {
	readonly settingsId: string;

	getIcon(icon: IconContribution): IconDefinition | undefined;
}

export type ThemeSettingTarget = ConfigurationTarget | undefined | 'auto' | 'preview';


export interface IWorkbenchThemeService extends IThemeService {
	readonly _serviceBrand: undefined;
	setColorTheme(themeId: string | undefined | IWorkbenchColorTheme, settingsTarget: ThemeSettingTarget): Promise<IWorkbenchColorTheme | null>;
	getColorTheme(): IWorkbenchColorTheme;
	/** Returns the selected theme and user customizations without window-local overlays. */
	getBaseColorTheme(): IWorkbenchColorTheme;
	getColorThemes(): Promise<IWorkbenchColorTheme[]>;
	getMarketplaceColorThemes(publisher: string, name: string, version: string): Promise<IWorkbenchColorTheme[]>;
	readonly onDidColorThemeChange: Event<IWorkbenchColorTheme>;

	/** Applies window-local colors computed from the base theme, without persisting them or changing the selected theme. */
	registerColorThemeOverlay(getColors: (theme: IWorkbenchColorTheme) => IColorMap): IDisposable;

	getPreferredColorScheme(): ColorScheme | undefined;

	setFileIconTheme(iconThemeId: string | undefined | IWorkbenchFileIconTheme, settingsTarget: ThemeSettingTarget): Promise<IWorkbenchFileIconTheme>;
	getFileIconTheme(): IWorkbenchFileIconTheme;
	getFileIconThemes(): Promise<IWorkbenchFileIconTheme[]>;
	getMarketplaceFileIconThemes(publisher: string, name: string, version: string): Promise<IWorkbenchFileIconTheme[]>;
	readonly onDidFileIconThemeChange: Event<IWorkbenchFileIconTheme>;

	setProductIconTheme(iconThemeId: string | undefined | IWorkbenchProductIconTheme, settingsTarget: ThemeSettingTarget): Promise<IWorkbenchProductIconTheme>;
	getProductIconTheme(): IWorkbenchProductIconTheme;
	getProductIconThemes(): Promise<IWorkbenchProductIconTheme[]>;
	getMarketplaceProductIconThemes(publisher: string, name: string, version: string): Promise<IWorkbenchProductIconTheme[]>;
	readonly onDidProductIconThemeChange: Event<IWorkbenchProductIconTheme>;
}

export interface IThemeScopedColorCustomizations {
	[colorId: string]: string;
}

export interface IColorCustomizations {
	[colorIdOrThemeScope: string]: IThemeScopedColorCustomizations | string;
}

export interface IThemeScopedTokenColorCustomizations {
	[groupId: string]: ITextMateThemingRule[] | ITokenColorizationSetting | boolean | string | undefined;
	comments?: string | ITokenColorizationSetting;
	strings?: string | ITokenColorizationSetting;
	numbers?: string | ITokenColorizationSetting;
	keywords?: string | ITokenColorizationSetting;
	types?: string | ITokenColorizationSetting;
	functions?: string | ITokenColorizationSetting;
	variables?: string | ITokenColorizationSetting;
	textMateRules?: ITextMateThemingRule[];
	semanticHighlighting?: boolean; // deprecated, use ISemanticTokenColorCustomizations.enabled instead
}

export interface ITokenColorCustomizations {
	[groupIdOrThemeScope: string]: IThemeScopedTokenColorCustomizations | ITextMateThemingRule[] | ITokenColorizationSetting | boolean | string | undefined;
	comments?: string | ITokenColorizationSetting;
	strings?: string | ITokenColorizationSetting;
	numbers?: string | ITokenColorizationSetting;
	keywords?: string | ITokenColorizationSetting;
	types?: string | ITokenColorizationSetting;
	functions?: string | ITokenColorizationSetting;
	variables?: string | ITokenColorizationSetting;
	textMateRules?: ITextMateThemingRule[];
	semanticHighlighting?: boolean; // deprecated, use ISemanticTokenColorCustomizations.enabled instead
}

export interface IThemeScopedSemanticTokenColorCustomizations {
	[styleRule: string]: ISemanticTokenRules | boolean | undefined;
	enabled?: boolean;
	rules?: ISemanticTokenRules;
}

export interface ISemanticTokenColorCustomizations {
	[styleRuleOrThemeScope: string]: IThemeScopedSemanticTokenColorCustomizations | ISemanticTokenRules | boolean | undefined;
	enabled?: boolean;
	rules?: ISemanticTokenRules;
}

export interface IThemeScopedExperimentalSemanticTokenColorCustomizations {
	[themeScope: string]: ISemanticTokenRules | undefined;
}

export interface IExperimentalSemanticTokenColorCustomizations {
	[styleRuleOrThemeScope: string]: IThemeScopedExperimentalSemanticTokenColorCustomizations | ISemanticTokenRules | undefined;
}

export type IThemeScopedCustomizations =
	IThemeScopedColorCustomizations
	| IThemeScopedTokenColorCustomizations
	| IThemeScopedExperimentalSemanticTokenColorCustomizations
	| IThemeScopedSemanticTokenColorCustomizations;

export type IThemeScopableCustomizations =
	IColorCustomizations
	| ITokenColorCustomizations
	| IExperimentalSemanticTokenColorCustomizations
	| ISemanticTokenColorCustomizations;

export interface ISemanticTokenRules {
	[selector: string]: string | ISemanticTokenColorizationSetting | undefined;
}

export interface ITextMateThemingRule {
	name?: string;
	scope?: string | string[];
	settings: ITokenColorizationSetting;
}

export interface ITokenColorizationSetting {
	foreground?: string;
	background?: string;
	fontStyle?: string; /* [italic|bold|underline|strikethrough] */
	fontFamily?: string;
	fontSize?: number;
	lineHeight?: number;
}

export interface ISemanticTokenColorizationSetting {
	foreground?: string;
	fontStyle?: string; /* [italic|bold|underline|strikethrough] */
	bold?: boolean;
	underline?: boolean;
	strikethrough?: boolean;
	italic?: boolean;
}

export interface ExtensionData {
	extensionId: string;
	extensionPublisher: string;
	extensionName: string;
	extensionIsBuiltin: boolean;
}

export namespace ExtensionData {
	export function toJSONObject(d: ExtensionData | undefined): any {
		return d && { _extensionId: d.extensionId, _extensionIsBuiltin: d.extensionIsBuiltin, _extensionName: d.extensionName, _extensionPublisher: d.extensionPublisher };
	}
	export function fromJSONObject(o: any): ExtensionData | undefined {
		if (o && isString(o._extensionId) && isBoolean(o._extensionIsBuiltin) && isString(o._extensionName) && isString(o._extensionPublisher)) {
			return { extensionId: o._extensionId, extensionIsBuiltin: o._extensionIsBuiltin, extensionName: o._extensionName, extensionPublisher: o._extensionPublisher };
		}
		return undefined;
	}
	export function fromName(publisher: string, name: string, isBuiltin = false): ExtensionData {
		return { extensionPublisher: publisher, extensionId: `${publisher}.${name}`, extensionName: name, extensionIsBuiltin: isBuiltin };
	}
}

export interface IThemeExtensionPoint {
	id: string;
	label?: string;
	description?: string;
	path: string;
	uiTheme?: ThemeTypeSelector;
	_watch: boolean; // unsupported options to watch location
}
