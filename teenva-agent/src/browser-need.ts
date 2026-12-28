const BROWSER = /\b(browser|screenshot|playwright|web ?page|localhost|http:\/\/|https:\/\/|click|ui test|e2e)\b/i;

/** Work on something a person looks at: the agent should be able to open the page and check the result. */
const WEB_UI = /\b(ui|ux|web ?(?:site|app)|pages?|front-?end|html|s?css|tailwind|bootstrap|react|next\.?js|vue|nuxt|svelte|angular|astro|jsx|tsx|dom|layout|responsive|dark mode|nav ?bar|sidebar|header|footer|hero|modal|dialog|dropdown|button|form|animation|stylesheet|styling)\b/i;

/** Whether a request needs the tools that open and use a web page. The editor chat and the Agents window share this rule. */
export function needsBrowserTools(prompt: string): boolean {
	return BROWSER.test(prompt) || WEB_UI.test(prompt);
}
