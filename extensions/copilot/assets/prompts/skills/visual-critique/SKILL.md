---
name: visual-critique
description: After UI edits, screenshot the page and critique it against the user requirements or design notes. Load when you changed HTML, CSS, JSX, Svelte or Vue UI, or the user asks for a visual review, design check or screenshot critique.
argument-hint: Page URL and what to check against
---

# Screenshot then critique

1. Open the page (`browser` action `open`, or editor `open_browser_page`). Use a workspace `file://` path when there is no server.
2. Take one clear screenshot of the changed UI (`browser` action `screenshot`, or editor `screenshot_page`). Use a viewport that matches the request (default desktop `1280×800`; for multi-width work, prefer `responsive-check` first).
3. Critique against the user's requirements and any design notes in the thread (or a linked spec / `.teenva/design-spec.png`). Keep the reply short and actionable.
4. Fix the serious mismatches you found, then screenshot again only if the change is visual.

## How to critique

If the model can see images, read the screenshot and compare it to the requirements. If it cannot, say so in one line and still list what to verify from the requirements (layout, spacing, hierarchy, copy, colour, empty states) so a human or vision pass can finish the check.

Write **3–7 bullets** max. Each bullet: what is wrong or missing, where on the page, and the fix. Prefer concrete UI words ("primary button has no label", "hero headline wraps under the logo at this width") over vague taste notes. Skip praise and process talk.

## Example shape

- Hero CTA sits under the fold; move it into the first viewport.
- Form labels use raw hex instead of the theme token; switch to the existing `--color-muted`.
- Nav links collide at 375; stack or collapse them (run `responsive-check` if not done).
