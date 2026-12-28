---
name: create-hook
description: 'Create a hook that enforces a policy or automates an agent event.'
argument-hint: What should be enforced or automated?
disable-model-invocation: true
---

Load the `agent-customization` skill and follow its "Hooks" section.

1. Take the event and the action (allow, block or add a message) from the request or the conversation. Ask only if one of them is unclear.
2. Add the entry to `.teenva/hooks.json`, keep the entries already there, and write the script.
3. Run the script once with sample input that should pass and once with input that should be blocked.
4. Finish with the files you changed and what the hook does.
