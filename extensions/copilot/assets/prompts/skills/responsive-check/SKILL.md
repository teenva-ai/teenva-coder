---
name: responsive-check
description: Check a web page at phone, tablet and desktop widths. Load after a layout change, or when the user asks for a responsive, mobile, layout or overflow review.
argument-hint: Page URL to check
---

# Responsive check at 375, 768 and 1280

1. Start or find the dev server and open the page with `open_browser_page`. A workspace `file://` path works when there is no server.
2. For each size below, run the snippet with `run_playwright_code`, then call `screenshot_page` with the same `pageId`.
3. Compare each screenshot with the checklist. Fix what your change broke, then check the widths you fixed again. Mention older problems without fixing them, unless the user asked for this review.
4. Report briefly: the width, what broke, and what you fixed or left. Base the result on the three screenshots.

| Width | Height | Role |
| --- | --- | --- |
| 375 | 812 | Phone |
| 768 | 1024 | Tablet |
| 1280 | 800 | Desktop |

```js
await page.setViewportSize({ width: 375, height: 812 });
await page.waitForTimeout(100);
```

Do not return a screenshot from the snippet. Its result comes back as text, not as an image.

## Checklist

- Content wider than the page, or sideways scrolling
- Cut-off text, labels or headings
- Controls or text that overlap
- At 375: tap targets under about 44px, or too close together
- Main buttons or navigation pushed off-screen
