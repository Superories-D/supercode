# Contributing to Supercode

Small, focused pull requests are welcome. For a bug report, include the Supercode version, platform, relevant CLI versions, reproduction steps and expected behavior. Use sample projects and accounts. Please read [SECURITY.md](SECURITY.md) before sharing logs.

## Local development

Use Node.js 24 and npm. On Windows x64 the native process hosts use the .NET Framework compiler in the Windows system directory. Run these commands from a clean checkout.

```sh
npm ci
npm run check
npm run dev
```

The first Electron launch may download its runtime. The desktop app stores data under its own profile. To test in isolation, choose a fresh directory with `CODEX_RELAY_DATA_DIR` before launching the app. Keep that directory outside the checkout. The legacy environment variable and the `relay:` IPC prefix are retained for compatibility.

| Area | Code | Focused checks |
| --- | --- | --- |
| Job state and recovery | `src/core/scheduler.ts` | `npm test -- tests/scheduler.test.ts` |
| Agent coordination | `src/core/subagent-worker.ts` | `npm test -- tests/cross-provider-subagents.test.ts` |
| Native sign-in | `src/core/gemini-accounts.ts` and `src/core/cockpit-antigravity.ts` | `npm test -- tests/antigravity-accounts.test.ts` |
| Visible progress | `src/renderer/WorkProgress.tsx` | `npm test -- tests/work-progress.test.tsx` |

Tests belong under `tests/`. Use a temporary directory for filesystem state and simulated responses for provider operations. Live CLI checks can use real accounts and consume quota. Keep them separate from normal CI.

## Before submitting

- Include regression coverage and note the commands you ran.
- For UI changes, check the supported languages and include a screenshot with fictional data.
- Keep generated installers, profiles, logs, secrets and vendor binaries out of Git.
- Use `npm run check:windows` for the Windows desktop build. Run `npm run package:win` and `npm run verify:windows:release` to verify Windows artifacts locally.
- Explain changes to permissions, data storage or account selection in the pull request.

Contributions to this repository are licensed under the [MIT license](LICENSE). Only contribute material you have the right to distribute under these terms.
