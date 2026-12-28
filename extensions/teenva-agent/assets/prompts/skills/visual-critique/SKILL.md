---
name: visual-critique
description: Screenshot a page and compare it with the user's requirements or design notes. Load after a layout change, or when the user asks for a visual review, design check or screenshot critique.
argument-hint: Page URL and what to check against
---

# Screenshot, then critique

1. Open the page with `open_browser_page`. A workspace `file://` path works when there is no server.
2. Take one clear screenshot of the changed UI with `screenshot_page`. For several widths, use the `responsive-check` skill instead.
3. Compare it with the user's requirements and any design notes, such as `.teenva/design-spec.png`. If you cannot see images, say so in one line and list what a person should check.
4. Write 3 to 7 bullets at most. Each names what is wrong or missing, where it is, and the fix. If nothing is wrong, say so.
5. Fix serious mismatches in the work you were asked to do, then take one more screenshot.

Example bullets:

- The main button sits below the fold. Move it into the first screen.
- Form labels use a raw hex color. Use the existing `--color-muted` token.
- Navigation links collide at 375. Stack or collapse them.
