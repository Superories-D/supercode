# Reporting a security issue

Use [GitHub private vulnerability reporting](https://github.com/Superories-D/supercode/security/advisories/new) for suspected security issues in Supercode. Please do not post exploits, account data or unredacted diagnostics in public issues.

Include the affected version, platform, impact and minimal steps to reproduce with synthetic data. For a desktop issue, mention whether it affects the installer, portable build or source checkout. The current preview is the active development line.

## Handling local data

- Treat chat logs, CLI output, prompts, screenshots, local project paths, IPC tokens and account backups as sensitive.
- Do not attach an entire profile or upload any authentication files. Remove secrets from excerpts before sharing.
- Review the project, sandbox, account and target provider before allowing tool use or delegating tasks. CLI requests can send relevant content to the selected provider.
- Use a separate test profile for experiments. Install native add-ons only from sources you trust. Native plugins run with your user privileges.
- Verify release checksums. The initial preview has no publisher signature. Checksums alone cannot authenticate a publisher.

If a credential was exposed, revoke it with the relevant service and review recent activity. Removing a public file does not invalidate a credential.
