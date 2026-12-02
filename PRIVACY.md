# Privacy Policy

_Last updated: 2026-12-02_

This policy explains what the **viaim Importer** Obsidian plugin ("the plugin") does and does not do with your data. It applies to the plugin as distributed through the Obsidian Community Plugins marketplace, GitHub releases, and BRAT.

## Summary

The plugin collects nothing and sends nothing to its author or any third party. It reads your viaim recordings by running viaim's own command line tool, `viaim-oversea-cli`, on your computer, and writes notes into your vault.

## What the plugin does

- When you open the import window, import, or when automatic sync runs, the plugin runs `viaim-oversea-cli` with read commands: list your recordings, read one recording's detail and summary versions, and report its version and sign-in status. It reads the program's output and writes notes, and optionally audio files, into the output folder you choose in your vault.
- When you click **Sign in**, the plugin runs the CLI's browser sign-in. You sign in on viaim's own web page. The plugin never sees your password or the sign-in token.
- It does not edit, share or delete anything in your viaim account. Reading a recording's detail can mark it as read in viaim, as opening it in viaim's app does, and that can move its change time.

## Data collection

- **No personal data is collected** by the plugin. Nothing is sent to the plugin's author.
- **No telemetry or analytics.** There is no tracking, crash reporting, or phone-home behavior of any kind.
- **Background activity only if you turn it on.** Automatic sync is off by default. When on, it runs the CLI on the schedule you set.

## Data storage

- The plugin's settings are stored by Obsidian in the plugin's `data.json` file in your vault, on your own device. They hold no password or token.
- Imported notes and audio stay inside your vault.
- The viaim CLI keeps its own sign-in, settings and cache in `~/.viaim-oversea-cli/` on your computer. That folder belongs to viaim's CLI, not to this plugin.

## Network use

- The plugin runs the viaim CLI, which connects to viaim's servers to read your recordings. viaim's own privacy policy covers that connection.
- When you turn on audio, the plugin downloads each recording's audio from the temporary link viaim returns (a viaim cloud storage address).
- The plugin contacts no other server.

## Third parties

- **viaim** receives the CLI's requests for your recordings, as it does when you use viaim's own apps.
- The plugin shares no data with anyone else.

## Disclaimer of liability

The plugin is provided free of charge, "AS IS", without warranty of any kind, as set out in the [MIT License](./LICENSE). To the maximum extent permitted by law, the maintainer is not liable for any loss, damage, or claim arising from use of the plugin.

## Information you choose to share

If you open a GitHub issue, discussion, or pull request, anything you paste there (file contents, screenshots, vault structure, system details) becomes **public**. The maintainer does not request this information and is not responsible for content you choose to post. Review and redact anything sensitive before submitting. To report a security vulnerability privately instead, see [SECURITY.md](./SECURITY.md).

## Changes to this policy

This policy may be updated as the plugin evolves. Material changes will be noted in [CHANGELOG.md](./CHANGELOG.md). The "last updated" date above reflects the current version.

## Contact

Questions about this policy: open an issue at [github.com/ckelsoe/obsidian-viaim-importer/issues](https://github.com/ckelsoe/obsidian-viaim-importer/issues). Do not use a public issue for security vulnerabilities; see [SECURITY.md](./SECURITY.md) for the private reporting channel.
