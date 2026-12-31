### Developing
Prior to beginning these steps, make sure the Teenva Coder repository is built.
- Follow the steps [here](../../../CONTRIBUTING.md#first-time-setup)
    - You may need to run `pnpm run compile` as well
- Make sure this setting is on in Teenva Coder (it is on by default):
    ```
    "teenva.agent.chat.languageContext.typescript.enabled": true
    ```
- Start the "Launch Teenva Agent with TypeScript Server Debugging" launch config
- Navigate to a TS file to ensure the TS server starts
- Start the "Attach to TypeScript Server" launch config
