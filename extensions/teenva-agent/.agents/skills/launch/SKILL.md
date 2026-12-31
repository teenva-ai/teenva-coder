---
name: launch
description: "Launch and automate the local Teenva Coder build with the Teenva Agent extension using @playwright/cli via Chrome DevTools Protocol. Use when you need to interact with the Teenva Coder UI, automate the chat panel, test the extension UI, or take screenshots. Triggers include 'automate Teenva Coder', 'interact with chat', 'test the UI', 'take a screenshot', 'launch with debugging'."
metadata:
  allowed-tools: Bash(npx @playwright/cli:*)
---

# Teenva Agent Extension Automation

Automate the local Teenva Coder build with `@playwright/cli`. The Teenva Agent extension is built into Teenva Coder, so launching the build from sources loads the compiled extension from `extensions/teenva-agent/dist/`. Teenva Coder is built on Electron/Chromium and exposes a Chrome DevTools Protocol (CDP) port that `@playwright/cli` can attach to, enabling the same snapshot-interact workflow used for web pages.

This skill reuses the launcher and helpers from the [repository launch skill](../../../../../.agents/skills/launch/SKILL.md). Read that skill for all launcher flags, Windows commands, parallel instances and debugger attach.

## Prerequisites

- **The repository must be installed and built.** Run `pnpm install` and `pnpm run compile` at the repository root once. `@playwright/cli` is a devDependency there, so invoke it with `npx @playwright/cli`.
- **The extension must be compiled first.** From `extensions/teenva-agent`, use `pnpm run compile` for a one-shot build, or `pnpm run watch` for iterative development.
- **Teenva AI needs an API key** for any flow that calls a model. No sign-in is required. See [Setting up Teenva AI](#setting-up-teenva-ai).
- **CSS selectors are internal implementation details.** Selectors like `.interactive-input-part`, `.monaco-editor`, and `.view-line` may change. If automation breaks, re-snapshot and check for selector changes.

Run the commands below from `extensions/teenva-agent`.

## Core Workflow

1. **Build** the extension
2. **Launch** the local Teenva Coder build with remote debugging enabled
3. **Attach** `npx @playwright/cli` to the CDP port
4. **Snapshot** to discover interactive elements
5. **Interact** using element refs
6. **Re-snapshot** after navigation or state changes

```bash
REPO="$(cd ../.. && pwd)"
LAUNCH_DIR="$REPO/.agents/skills/launch"
export PW_SESSION="teenva-$$"   # unique name, so parallel agents do not share a session

# Build and launch. The launcher returns once CDP is ready.
pnpm run compile
INFO=$("$LAUNCH_DIR/scripts/launch.sh" --repo "$REPO" | tail -n1)
CDP=$(node -p 'JSON.parse(process.argv[1]).cdpPort' "$INFO")
PID=$(node -p 'JSON.parse(process.argv[1]).pid' "$INFO")
RUN_DIR=$(node -p 'JSON.parse(process.argv[1]).runDir' "$INFO")

npx @playwright/cli -s=$PW_SESSION attach --cdp=http://127.0.0.1:$CDP

# Verify you're connected to the right target (not about:blank)
npx @playwright/cli -s=$PW_SESSION tab-list
npx @playwright/cli -s=$PW_SESSION snapshot
```

On Windows, use the PowerShell launcher:

```powershell
$repo = (Resolve-Path ..\..).Path
$launchDir = Join-Path $repo '.agents\skills\launch'
$pwSession = "teenva-$PID"

pnpm run compile
$info = & (Join-Path $launchDir 'scripts\launch.ps1') --repo $repo | Select-Object -Last 1 | ConvertFrom-Json
npx @playwright/cli "-s=$pwSession" attach "--cdp=http://127.0.0.1:$($info.cdpPort)"
```

Always pass `--repo`, because the launcher only finds the repository on its own when run from the repository root. Keep passing the same `-s=$PW_SESSION` on every `@playwright/cli` call.

### Launch options

```bash
"$LAUNCH_DIR/scripts/launch.sh" --repo "$REPO" --agents                      # Agents window
"$LAUNCH_DIR/scripts/launch.sh" --repo "$REPO" --disable-workspace-trust     # trusted content only
"$LAUNCH_DIR/scripts/launch.sh" --repo "$REPO" --source-user-data-dir <path> # seed from another profile
"$LAUNCH_DIR/scripts/launch.sh" --repo "$REPO" -- <workspace-path>           # open a workspace
```

The launcher copies a source profile (`~/.vscode-oss-dev` by default) into a throwaway directory and picks free ports. The launch JSON also includes `extHostPort` for debugging the extension host and `agentHostPort` for debugging the agent runtime used by the Agents window.

## Setting up Teenva AI

If the launched profile has no API key, Teenva Coder shows the "Set up Teenva AI" form when a chat message is sent. The form also opens from the Command Palette with **Teenva AI: Set Up Model**.

Ask the user to enter the key in that window themselves. Never ask for the key in chat, type it through automation, or write it to logs.

A key entered in a throwaway profile is discarded with that profile. To keep it for future launches, follow the bootstrap steps in [Handle a missing Teenva AI API key](../../../../../.agents/skills/launch/SKILL.md#handle-a-missing-teenva-ai-api-key) with the user's agreement.

## Launching Manually

To keep one persistent profile for this checkout, start the build directly with the same script the **Launch Teenva Agent** debug configuration uses. `.vscode-ext-debug/` is gitignored.

```bash
pnpm run compile
mkdir -p .vscode-ext-debug
(unset ELECTRON_RUN_AS_NODE GIT_CONFIG_COUNT GIT_CONFIG_PARAMETERS
 nohup ../../scripts/code.sh --remote-debugging-port=9224 --user-data-dir="$PWD/.vscode-ext-debug/user-data" \
   > .vscode-ext-debug/code.log 2>&1 &
 echo $! > .vscode-ext-debug/pid)

# Wait for Teenva Coder to start, retry until attached
for i in $(seq 1 20); do npx @playwright/cli -s=$PW_SESSION attach --cdp=http://127.0.0.1:9224 2>/dev/null && break || sleep 3; done
```

On Windows (PowerShell):

```powershell
Start-Process ..\..\scripts\code.bat -ArgumentList '--remote-debugging-port=9224', "--user-data-dir=`"$PWD\.vscode-ext-debug\user-data`""
```

- `--remote-debugging-port=9224` enables CDP. Port 9222 is used by the repository's debug configurations and 9223 by the TypeScript server debugging configuration.
- `--user-data-dir=<path>` keeps this instance separate from other running instances. Without it, Teenva Coder forwards the arguments to a running instance and exits with "Sent env to running instance. Terminating...", and CDP never starts.
- Add `--agents` to open the Agents window.

A manual launch also works as the source for an isolated launch: pass `--source-user-data-dir "$PWD/.vscode-ext-debug/user-data"` to the launcher.

## Screenshots

Take screenshots at key moments: after launch, before and after interactions, and when something goes wrong. Save them in a timestamped folder so each run is isolated:

```bash
SCREENSHOT_DIR="$PWD/.vscode-ext-debug/screenshots/$(date +%Y-%m-%dT%H-%M-%S)"
mkdir -p "$SCREENSHOT_DIR"
npx @playwright/cli -s=$PW_SESSION screenshot --filename="$SCREENSHOT_DIR/after-launch.png"

# Windows (PowerShell):
# $screenshotDir = ".vscode-ext-debug\screenshots\$(Get-Date -Format 'yyyy-MM-ddTHH-mm-ss')"
# New-Item -ItemType Directory -Force -Path $screenshotDir
```

## Tab Management

Teenva Coder uses multiple windows and webviews. Use tab commands to list and switch between them:

```bash
npx @playwright/cli -s=$PW_SESSION tab-list
npx @playwright/cli -s=$PW_SESSION tab-select 2
```

If a target looks stale, run `npx @playwright/cli -s=$PW_SESSION close` and reattach.

## Restarting After Code Changes

The extension host loads the compiled bundle at startup, so restart Teenva Coder after changing extension source.

```bash
pnpm run compile

npx @playwright/cli -s=$PW_SESSION close
kill "$PID" 2>/dev/null || true
rm -rf "$RUN_DIR"

INFO=$("$LAUNCH_DIR/scripts/launch.sh" --repo "$REPO" | tail -n1)
CDP=$(node -p 'JSON.parse(process.argv[1]).cdpPort' "$INFO")
PID=$(node -p 'JSON.parse(process.argv[1]).pid' "$INFO")
RUN_DIR=$(node -p 'JSON.parse(process.argv[1]).runDir' "$INFO")

npx @playwright/cli -s=$PW_SESSION attach --cdp=http://127.0.0.1:$CDP
npx @playwright/cli -s=$PW_SESSION snapshot
```

For a manual launch, stop it as described in [Cleanup](#cleanup) and start it again with the same flags.

> **Tip:** If you're iterating frequently, run `pnpm run watch` in a separate terminal so compilation happens automatically. You still need to relaunch Teenva Coder to load the new bundle.

## Interacting with Monaco Editor (Chat Input, Code Editors)

Teenva Coder uses Monaco Editor for the chat input and code editors. `fill` and `type` can silently fail there, so use the helpers from the repository launch skill.

### Sending a Chat Message

```bash
# Open and focus the chat input (workbench or Agents window)
npx @playwright/cli -s=$PW_SESSION run-code --filename="$LAUNCH_DIR/playwrightScripts/focus-chat-input.ts"

# Paste the prompt. The helper reads $PW_SESSION and verifies the text.
node "$LAUNCH_DIR/scripts/monaco-paste.ts" 'Explain what this repository does.'

# Send the message
npx @playwright/cli -s=$PW_SESSION press Enter

# Wait for the response to finish loading before re-snapshotting
sleep 2
for i in $(seq 1 60); do
  npx @playwright/cli -s=$PW_SESSION eval 'document.querySelector(".chat-response-loading") ? "chat-" + "busy" : "idle"' 2>/dev/null | grep -q chat-busy || break
  sleep 1
done
npx @playwright/cli -s=$PW_SESSION snapshot
```

Use `--append` to keep existing text, `--no-verify` for very long prompts, or pipe text through stdin.

### Keystrokes

`press` works whenever focus is on a Monaco editor. It is the fallback for typing, one character at a time:

```bash
npx @playwright/cli -s=$PW_SESSION press H
npx @playwright/cli -s=$PW_SESSION press i
npx @playwright/cli -s=$PW_SESSION press Space
npx @playwright/cli -s=$PW_SESSION press Enter        # Send message / new line

# Send to new chat
npx @playwright/cli -s=$PW_SESSION press Meta+Shift+Enter      # macOS
npx @playwright/cli -s=$PW_SESSION press Control+Shift+Enter   # Linux / Windows
```

### What Does NOT Work

| Method | Result | Reason |
|--------|--------|--------|
| `click <ref>` on editor | "Element blocked by another element" | Monaco overlays a transparent div over the textarea |
| `fill` or `type` | Input may stay empty | Monaco's `native-edit-context` does not react to that input |
| Setting `textarea.value` + dispatching `input` event via `eval` | No effect | Monaco doesn't read from the textarea's value property |

### Fallback: Focus via JavaScript Mouse Events

If the focus helper fails in the regular workbench, focus the chat input via JavaScript:

```bash
npx @playwright/cli -s=$PW_SESSION eval '
(() => {
  const inputPart = document.querySelector(".interactive-input-part");
  const editor = inputPart.querySelector(".monaco-editor");
  const rect = editor.getBoundingClientRect();
  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  editor.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: x, clientY: y }));
  editor.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: x, clientY: y }));
  editor.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: x, clientY: y }));
  return "activeElement: " + document.activeElement?.className;
})()'
```

After JS mouse events, `document.activeElement` becomes a `DIV` with class `native-edit-context`, the editor's native text editing surface.

### Verifying Text in Monaco

Monaco renders text in `.view-line` elements:

```bash
npx @playwright/cli -s=$PW_SESSION eval '
(() => {
  const inputPart = document.querySelector(".interactive-input-part");
  return Array.from(inputPart.querySelectorAll(".view-line")).map(vl => vl.textContent).join("|");
})()'
```

The Agents window uses different wrappers. See the repository launch skill for its selectors.

### Clearing Monaco Input

```bash
npx @playwright/cli -s=$PW_SESSION press Meta+a      # macOS
npx @playwright/cli -s=$PW_SESSION press Control+a   # Linux / Windows

npx @playwright/cli -s=$PW_SESSION press Backspace
```

## Troubleshooting

### "Connection refused" or "Cannot connect"

- Check that you are using the `cdpPort` from the latest launch. It changes on every launch.
- Read the log: `$RUN_DIR/code.log` for the launcher, or `.vscode-ext-debug/code.log` for a manual launch.
- For a manual launch, check that the port isn't in use by another process (`lsof -i :9224` on macOS / Linux, `netstat -ano | findstr 9224` on Windows).

### Changes to the extension do not appear

- Confirm that `pnpm run compile` succeeded and that you relaunched Teenva Coder. The launcher does not rebuild stale extension output.

### Elements not appearing in snapshot

- Use `tab-list` to list targets and switch to the right one with `tab-select <index>`.

### Cannot type in Monaco inputs

- Use the focus and paste helpers, or individual `press` commands. See "Interacting with Monaco Editor" above.

### Screenshots fail with "Permission denied" (macOS)

If `screenshot` returns "Permission denied", your terminal needs Screen Recording permission. Grant it in **System Settings → Privacy & Security → Screen Recording**. As a fallback, use the `eval` verification snippet to confirm text was entered.

## Cleanup

**Always stop the instance you launched when you're done.** Leaving it running wastes resources and holds the CDP port.

```bash
npx @playwright/cli -s=$PW_SESSION close

# Launcher instance
kill "$PID" 2>/dev/null || true
rm -rf "$RUN_DIR"

# Manual instance (keeps the profile)
kill "$(cat .vscode-ext-debug/pid)" 2>/dev/null || true
```

On Windows (PowerShell):

```powershell
# Launcher instance
& (Join-Path $launchDir 'scripts\cleanup\cleanup.ps1') -RunDir $info.runDir -PlaywrightSession $pwSession

# Manual instance (keeps the profile)
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like "*$PWD\.vscode-ext-debug\user-data*" } | ForEach-Object { Stop-Process -Id $_.ProcessId }
```
