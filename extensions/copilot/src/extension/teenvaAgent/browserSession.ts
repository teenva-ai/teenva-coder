/**
 * Editor re-export of the shared headless Playwright session (5.8.F3).
 * Implementation lives in teenva-agent so the standalone runtime can use it too.
 */
export {
	BrowserSession,
	browserToolEnabled,
	isAllowedUrl,
	resolveBrowserUrl,
	type A11yAuditOptions,
	type A11yAuditResult,
} from '../../../../../teenva-agent/src/browser-session.ts';
