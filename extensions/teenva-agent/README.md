# Teenva AI

Teenva AI is the built-in AI assistant in Teenva Coder. It helps you understand, write and change code in your workspace.

## What it does

- **Coding agent**: Works through multi-step tasks in the chat panel. It can read and search your code, edit files and run terminal commands, subject to your permissions and approvals.
- **Modes**: Use Ask for read-only answers, Plan to get a plan that waits for your approval, and Agent to make edits and run tools.
- **Agents window**: Provides the agent runtime for following session progress and approvals in the Agents window.
- **Inline chat**: Ask for a focused change directly in the editor.
- **Code suggestions**: Get inline suggestions as you type and next edit suggestions based on your recent changes.
- **Customization**: Guide the agent with project rules and extend it with tools from MCP servers.

## Get started

1. Open the Command Palette and run **Teenva AI: Set Up Model**. If you send a chat message before setup, Teenva Coder opens the setup form for you.
2. Keep **Teenva AI** selected as the provider and paste your Teenva AI API key.
3. Save the form, then open the chat panel and send a message. The default model is `teenva-ai`.

No sign-in is needed. Your API key is kept in your operating system's credential store, and code suggestions use the same model and key as chat.

To use a different model, choose another provider in the same setup form and enter your own key and model settings.

## Settings

Search for `teenva.agent` in Settings to see all options. A few useful ones:

| Setting | Default | What it controls |
| --- | --- | --- |
| `teenva.agent.reasoning` | `auto` | Whether the Teenva model thinks before it answers: `auto`, `on` or `off`. |
| `teenva.agent.chat.localeOverride` | `auto` | The language Teenva AI responds in. |
| `teenva.agent.preRetrievalTokens` | `6000` | How many tokens of relevant code the agent receives at the start of each turn. `0` turns this off. |
| `teenva.agent.knowledgeInjection` | `on` | How much engineering guidance from the Teenva Knowledge base the agent receives: `on`, `digest-only` or `off`. |
| `teenva.agent.allowOutsideWorkspace` | `false` | Whether the agent may create, edit, move or delete files outside the open workspace. |
| `teenva.agent.enable` | On for most languages | Inline suggestions per language. |
| `teenva.agent.nextEditSuggestions.enabled` | `true` | Whether next edit suggestions are shown. |

## Learn more

See the [Teenva Coder documentation](https://coder.teenvaai.in/docs) for guides and reference, or visit [Support](https://coder.teenvaai.in/support) for help.

[Privacy](https://coder.teenvaai.in/privacy) · [Terms](https://coder.teenvaai.in/terms)

## License

Licensed under the [MIT License](LICENSE.txt).
