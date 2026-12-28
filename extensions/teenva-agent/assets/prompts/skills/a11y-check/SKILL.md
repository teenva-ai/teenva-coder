---
name: a11y-check
description: Check a web page for accessibility problems with axe-core. Load when you add or change forms, controls, images or page structure, or when the user asks for an accessibility, WCAG, contrast, alt text or keyboard review.
argument-hint: Page URL to audit
---

# Accessibility check with axe-core

1. Start or find the dev server and open the page with `open_browser_page`.
2. Run the snippet below with `run_playwright_code`. It loads axe-core into the page and returns compact JSON. Offline it fails with a clear error; then review the HTML by hand.
3. Fix the `critical` and `serious` violations your change caused, then run the check again. Mention older ones without fixing them, unless the user asked for this review.
4. Keep labels on inputs, alt text on images, names on buttons and links, correct roles, visible keyboard focus, and enough colour contrast. Do not hide a problem with `aria-hidden` or by removing the element.

Tags used: `wcag2a`, `wcag2aa`, `wcag21aa`, `best-practice`. Change the `["wcag2a", ...]` list in the snippet to narrow the run.

```js
return (async (page) => {
	const hasAxe = await page.evaluate(() => Boolean(window.axe));
	if (!hasAxe) {
		await page.addScriptTag({ url: "https://cdn.jsdelivr.net/npm/axe-core@4.10.3/axe.min.js" });
	}
	const result = await page.evaluate(async (tags) => {
	if (!window.axe) { return { error: 'axe-core is not loaded' }; }
	const raw = await window.axe.run(document, { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations', 'incomplete'] });
	const trim = (items) => items.map((rule) => ({
		id: rule.id,
		impact: rule.impact || 'minor',
		help: rule.help,
		nodes: rule.nodes.slice(0, 5).map((node) => ({ target: node.target, html: String(node.html || '').slice(0, 160) })),
		nodeCount: rule.nodes.length,
	}));
	return { url: location.href, violations: trim(raw.violations), incomplete: raw.incomplete.length, passes: raw.passes ? raw.passes.length : 0 };
}, ["wcag2a","wcag2aa","wcag21aa","best-practice"]);
	return JSON.stringify(result);
})(page);
```
