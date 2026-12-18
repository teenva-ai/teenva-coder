/** Static accessibility rule for UI work (5.5.F2). The parent wires it into the system prompt for workspaces with UI files. */
export const A11Y_NOTE = [
	'Accessibility: after UI edits, open the page and run axe-core (the a11y-check snippet in run_playwright_code, or the a11y audit).',
	'Fix every critical and serious violation before you finish.',
	'Keep labels on inputs, alt text on images, button and link names, correct roles, visible keyboard focus, and enough colour contrast.',
].join(' ');
