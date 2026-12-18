---
name: responsive-check
description: Check a web page at phone, tablet and desktop widths after UI edits. Load when you changed HTML, CSS, JSX, Svelte or Vue UI, or the user asks for a responsive, mobile, layout or overflow review.
argument-hint: Page URL to check
---

# Responsive check at 375 / 768 / 1280

1. Start or find the dev server and open the page (`browser` action `open`, or editor `open_browser_page`). A workspace `file://` path is fine when there is no server.
2. Capture one screenshot at each width below. Prefer the standalone/editor `browser` tool with `action: "screenshot"` and `viewport: { width, height }` when it is available. Otherwise set the size with `run_playwright_code`, then call `screenshot_page` (or return a screenshot from the same snippet).
3. Review each shot against the checklist. Fix clear breaks, then re-check the widths you changed.
4. Report a short list: width, what broke, what you fixed (or left). Do not claim the layout is fine without looking at the three shots.

Widths (height is a typical frame; use full-page only when the fold hides the issue):

| Width | Height | Role |
| --- | --- | --- |
| 375 | 812 | Phone |
| 768 | 1024 | Tablet |
| 1280 | 800 | Desktop |

## Checklist (every width)

- Horizontal overflow or page-level scroll from content wider than the viewport
- Cut-off or truncated text, labels, or headings
- Overlapping controls, text over controls, or stacked elements that hide each other
- Tap targets that are too small or too close to use on 375 (aim for ~44px hit area and clear gaps)
- Important CTAs or nav pushed off-screen or unreachable without awkward scroll

## Preferred: `browser` screenshot + viewport

```json
{ "action": "screenshot", "viewport": { "width": 375, "height": 812 } }
```

Repeat for `768×1024` and `1280×800`.

## Fallback: `run_playwright_code` then `screenshot_page`

Run once per width (or return three buffers in one call if the host allows). Example for one width:

```js
async (page) => {
	await page.setViewportSize({ width: 375, height: 812 });
	await page.waitForTimeout(100);
	return await page.screenshot({ type: 'png', fullPage: false });
}
```

If the snippet cannot return image bytes, set the viewport with the same `setViewportSize` call, then use `screenshot_page` on that page.
