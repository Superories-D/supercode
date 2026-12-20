<p align="center">
  <img src="build-resources/relay.png" width="80" alt="Supercode">
</p>

<h1 align="center">Supercode</h1>

<p align="center">Run Codex and Antigravity together in a local coding workspace.</p>

<p align="center">
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="https://github.com/Superories-D/supercode/releases">Windows downloads</a> ·
  <a href="CONTRIBUTING.md">Contribute</a> ·
  <a href="SECURITY.md">Security</a>
</p>

Give Codex a task, ask Antigravity to review one part, and follow both from the same project. Supercode starts the installed CLIs, records work locally and shows when an agent needs a decision.

![Supercode showing a download recovery task, current plan step and completed commands](docs/workspace-en.png)

*Windows workspace with sample data. The expanded work summary shows a plan supplied by the agent.*

## First run

1. Download **Setup** or **Portable** for Windows x64 from [Releases](https://github.com/Superories-D/supercode/releases). The preview binaries are unsigned. Check the published SHA-256 digest before running them.
2. Add a project you trust. In Settings, check the paths to the CLIs you want to use. Connect Codex through its own sign-in flow. For Antigravity, sign in with `agy` first, then connect the local CLI under Accounts.
3. Open a chat and ask for a read-only review. To let the main agent delegate, enter `/subagent on` and send a task such as the following.

> Review the current diff. Ask an Antigravity subagent to look for retry bugs. Compare its findings with the tests and tell me what is still unverified. Do not edit files.

You can use a single provider. Cross-provider delegation needs both CLIs and access to the requested models. Each provider processes its own requests under your account. Review which files and prompts you share.

## Working with agents

| While you work | What to use |
| --- | --- |
| Follow a long task | Expand **Work summary** to see recent actions, plan steps when available, and approval requests. |
| Resume interrupted work | Reopen a project and review the saved conversation. A provider quota stop pauses the main task until you resume it. |
| Choose Codex speed | Set the account default. Use `/fast`, `/fast off` or `/fast auto` in a chat. Availability and usage depend on the model and plan. |
| Review a change | Inspect the project files, Git diff and terminal alongside the conversation. |

## Accounts and data

The Windows profile is stored in `%APPDATA%\Supercode`. Supercode has a separate desktop identity from Codex Relay. It does not migrate the older profile on installation. Chat records and command output may contain sensitive data.

Supercode uses the native Antigravity CLI for authentication. There is no Google token import. Cockpit Tools integration is optional. Connecting the current Codex login and listing every Cockpit workspace are separate operations. Listing all workspaces requires a compatible, separately installed session bridge. This repository and its installers do not include that bridge.

## Build from source

Use Node.js 24 and npm. Windows x64 builds also use the .NET Framework C# compiler supplied with Windows. From a Git checkout, run

```sh
npm ci
npm run check
npm run dev
```

Use `npm run package:win` on Windows for the installer and portable executable. Run `npm run package:source` followed by `npm run verify:source` to check an independent source archive. See [Contributing](CONTRIBUTING.md) for targeted tests and the source layout.

## License

[MIT](LICENSE). Supercode continues the Codex Relay project. It is an independent client. OpenAI, Google, and Cockpit Tools do not sponsor this project. Provider software, services and external plugins retain their own terms.
