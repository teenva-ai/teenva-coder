# Teenva Coder Agents Instructions

This file provides instructions for AI coding agents working with the Teenva Coder codebase.

For detailed project overview, architecture, coding guidelines, and validation steps, see the [Agent Instructions](.github/agent-instructions.md).

Prefer `CancellationToken`/`CancellationTokenSource` internally and adapt `AbortSignal` only at native or third-party API boundaries; see the [cancellation guidance](.github/agent-instructions.md#cancellation).
