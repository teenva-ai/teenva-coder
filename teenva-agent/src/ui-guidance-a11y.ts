/** Static accessibility rule for UI work (5.5.F2). The parent wires it into the system prompt for workspaces with UI files. */
export const A11Y_NOTE = [
	'Accessibility: when you add or change forms, controls, images or page structure, run the a11y-check skill once.',
	'Fix the critical and serious violations your change caused, and mention older ones without fixing them.',
	'Keep labels on inputs, alt text on images, button and link names, correct roles, visible keyboard focus, and enough colour contrast.',
].join(' ');
