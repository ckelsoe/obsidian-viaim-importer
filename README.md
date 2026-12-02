# viaim Importer

[![CI](https://img.shields.io/github/actions/workflow/status/ckelsoe/obsidian-viaim-importer/ci.yml?branch=main&label=CI&logo=github)](https://github.com/ckelsoe/obsidian-viaim-importer/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/actions/workflow/status/ckelsoe/obsidian-viaim-importer/release.yml?label=Release&logo=github)](https://github.com/ckelsoe/obsidian-viaim-importer/actions/workflows/release.yml) [![GitHub Downloads](https://img.shields.io/github/downloads/ckelsoe/obsidian-viaim-importer/total?logo=github&label=Downloads)](https://github.com/ckelsoe/obsidian-viaim-importer/releases) [![Obsidian](https://img.shields.io/badge/Obsidian-v1.13.0%2B-7C3AED?logo=obsidian&logoColor=white)](https://obsidian.md) [![License](https://img.shields.io/github/license/ckelsoe/obsidian-viaim-importer)](https://github.com/ckelsoe/obsidian-viaim-importer/blob/main/LICENSE) [![Latest Release](https://img.shields.io/github/v/release/ckelsoe/obsidian-viaim-importer?label=Latest)](https://github.com/ckelsoe/obsidian-viaim-importer/releases/latest)

Bring your [viaim](https://www.viaim.ai) recordings into Obsidian. Each recording becomes a note with viaim's summary, its mind map, any extra summary versions (such as highlights), a chapter list and the full transcript with speakers and timestamps. You can save the audio next to the note too.

The plugin reads your recordings through **viaim's own command line tool, `viaim-oversea-cli`**, which you install from viaim and sign in to once. viaim has no public API. viaim publishes the CLI for people and AI agents, and the plugin uses it the same way. The plugin only runs the CLI's read commands: it does not edit, share or delete anything in your viaim account. Reading a recording can mark it as read in viaim, as opening it in viaim's app does.

> This is a community plugin. It is not made or endorsed by viaim.

## Contents

- [Before you install](#before-you-install)
- [What it does](#what-it-does)
- [What it will not do](#what-it-will-not-do)
- [Requirements](#requirements)
- [Installation](#installation)
- [Connect your viaim account](#connect-your-viaim-account)
- [Importing](#importing)
- [Automatic sync](#automatic-sync)
- [Renaming a recording](#renaming-a-recording)
- [What a note looks like](#what-a-note-looks-like)
- [Settings](#settings)
- [Limitations](#limitations)
- [Troubleshooting](#troubleshooting)
- [Privacy](#privacy)
- [Community](#community)
- [License](#license)

## Before you install

- **You need a viaim account** with recordings in viaim's cloud.
- **You need viaim's CLI.** The plugin runs `viaim-oversea-cli`, a program viaim publishes. It is closed source and is not part of this plugin. viaim's installer puts it in `~/.local/bin` (macOS and Linux) or `%LOCALAPPDATA%\viaim-oversea-cli` (Windows).
- **Network use.** The plugin itself opens no connection except to download audio, when you turn that on. The viaim CLI it runs connects to viaim's servers to read your recordings. Audio comes from the temporary link viaim returns.
- **Files outside your vault.** The plugin runs the CLI program from outside your vault. The CLI keeps its sign-in, settings and cache in `~/.viaim-oversea-cli/`.
- **Desktop only.** Obsidian on a phone or tablet cannot run other programs, so the plugin installs on desktop only.

## What it does

- Lists your viaim recordings in an import window, each marked **New**, **Imported** or **Update available**.
- Writes one note per recording with:
  - frontmatter: `viaim-id`, date, start and end time, duration, speakers;
  - viaim's **Summary**;
  - the **Mind map** as a nested list;
  - **To-dos** as Obsidian tasks (`- [ ]`), when viaim has any;
  - each extra summary version viaim made, such as **Highlights** or a template summary, as its own section;
  - the **Transcript**, with a clickable chapter list from viaim's real-time summary topics.
- Optionally downloads the audio into a `-assets` folder next to the note and embeds it.
- Files notes into folders and names them from templates you build with insert buttons and a live preview.
- Syncs new and changed recordings in the background, if you turn it on.
- Renames an imported note together with its `-assets` folder.

Uploaded documents (PDFs, slides and spreadsheets you added to viaim) are not recordings, so they are not listed.

## What it will not do

- **It never changes your recordings in viaim.** The plugin runs only the CLI's list, detail, summary, version and sign-in-status commands, and the sign-in you start. Reading a recording can mark it as read.
- **It never sees your viaim password or sign-in.** You sign in on viaim's own web page. The CLI keeps the result in its own folder.
- **It never overwrites a note it did not write.** If a note with the same name exists and was not imported by this plugin, the new note is saved beside it with " 2" added to the name.
- **It keeps your own writing.** The note body the plugin writes sits between two hidden markers. Text you add above or below them stays when you import the recording again. Properties you add yourself are kept.
- **It writes only into its output folder.** Notes you move out of that folder count as imported and are left where you put them.
- **It does not phone home.** No telemetry, no analytics.

## Requirements

- Obsidian 1.13.0 or later, on desktop (macOS, Windows or Linux).
- A viaim account.
- viaim's CLI, `viaim-oversea-cli`. Install it with viaim's installer:
  - macOS or Linux: `curl -fsSL https://f.viaim.ai/Firmware_package/release/install-unix.sh | bash`
  - Windows (PowerShell): see viaim's instructions for `install-windows.ps1`.

  Read any script before you run it. The installer also adds a small helper app that finishes the browser sign-in.

## Installation

### From Community plugins

1. Open **Settings → Community plugins** and turn off Restricted mode if it is on.
2. Click **Browse** and search for **viaim Importer**.
3. Click **Install**, then **Enable**.

### Via BRAT

1. Install the [BRAT](https://github.com/TfTHacker/obsidian42-brat) plugin.
2. In BRAT, choose **Add beta plugin** and enter `https://github.com/ckelsoe/obsidian-viaim-importer`.
3. Enable **viaim Importer** under **Settings → Community plugins**.

### Manual install

1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/ckelsoe/obsidian-viaim-importer/releases/latest).
2. Put them in a folder named `viaim-importer` inside your vault's `.obsidian/plugins/` folder.
3. Reload Obsidian and enable **viaim Importer** under **Settings → Community plugins**.

## Connect your viaim account

1. Install viaim's CLI (see [Requirements](#requirements)).
2. In Obsidian, open **Settings → viaim Importer**.
3. Click **Sign in**. viaim's sign-in page opens in your browser. Sign in there.
4. Click **Check connection**. It shows the CLI version when everything works.

If you installed the CLI somewhere else, put its full path in **viaim CLI location**. You can also sign in from a terminal with `viaim-oversea-cli auth web-login`; the plugin uses the same sign-in.

## Importing

Click the ribbon button (a vocal mic by default), or run **viaim Importer: Import recordings** from the command palette.

At the top of the import window, choose what to import: **Summary, mind map, to-dos**, **Transcript**, **Audio**. The starting choice comes from **What to import** in the settings.

| Badge | Meaning |
|---|---|
| **New** | Not in your vault yet. Checked for you. |
| **Update available** | The recording's content changed in viaim after you imported it. Checked for you. |
| **Imported** | Already in your vault and unchanged. |
| **Ignored** | You chose to ignore it. Automatic sync skips it too. |

Click **Import**. When a recording was imported before, the plugin follows **When a note already exists**: ask each time, update it, or skip it. If viaim has no transcript or summary for a recording yet, the plugin writes a short placeholder note (you can turn that off), which a later import replaces.

The CLI reads each recording separately, so an import takes a few seconds per recording.

## Automatic sync

Turn on **Sync automatically** and pick an interval. In the background, the plugin imports new recordings and updates the notes of recordings that changed in viaim, using your **What to import** choices. Before it updates a note, it compares the content, so a recording that only looks changed leaves its note alone. It imports at most 25 recordings per run. **viaim Importer: Sync new and changed recordings now** runs it on demand.

If the CLI is signed out, sync pauses until you sign in again.

## Renaming a recording

Run **viaim Importer: Rename recording** on an imported note, or right-click it and choose **Rename imported recording**. The note and its `-assets` folder are renamed together. The title in viaim does not change.

## What a note looks like

```markdown
---
viaim-id: "4d4b0c1e00004000800000000000000a"
viaim-url: "https://web.viaim.ai/cloud/workspace"
date: 2026-11-03
start-time: "2026-11-03T21:37:21+00:00"
end-time: "2026-11-03T22:13:57+00:00"
duration: "37m"
speakers: [Speaker 1, Speaker 2]
source: viaim
---

# 2026-11-03 Weekly planning

## Summary
...

## Mind map

- Weekly planning
	- Opening
		- Agenda shared

## Highlights
...

---

#### Transcript

##### Chapters
- [[#00:01 Opening|**[00:01]** Opening]]
...
```

## Settings

| Group | Settings |
|---|---|
| Connection | **viaim CLI location** (empty uses the installer's location). **Status**, with **Check connection** and **Sign in**. |
| Output | Output folder (default `viaim`), subfolder and note name templates with a live preview, a datetime property, time zone, extra frontmatter, keep properties you add, replacement character, and what to do when a note already exists. |
| What to import | Summary, mind map and to-dos; transcript; audio. |
| Transcript | Layout (heading, collapsed callout, or a separate `Transcript.md`), fold on write, heading level. |
| Tags | Your own comma-separated tags, or none. |
| Import window | Placeholder notes, and closing the results automatically. |
| Automatic sync | On or off, and the interval. |
| Appearance | Show or hide the ribbon button, and pick its icon. |
| Troubleshooting | Debug logging to the developer console. |

## Limitations

- **Desktop only.** The CLI cannot run on Obsidian mobile.
- **No link to a single recording.** viaim's web app has no address for one recording, so `viaim-url` opens your viaim workspace.
- **Time zone.** viaim does not report the zone a recording was made in, so times use the zone set under **Time zone**, or your computer's.
- **Not imported yet:** photos taken during a recording, and translations.
- **The CLI can update itself.** viaim can require a newer CLI, which installs itself before the next command. If viaim changes the CLI's output, the plugin reports an error instead of writing a broken note.

## Troubleshooting

- **"The viaim CLI was not found"**: install it, or set **viaim CLI location** to its full path.
- **"The viaim CLI is not signed in"**: click **Sign in** in the settings, or run `viaim-oversea-cli auth web-login` in a terminal.
- **"viaim is limiting requests"**: wait a few minutes and try again.
- **An import shows failures**: the results list the reason for each one. **Copy details** copies them.
- **Something else**: turn on **Debug logging**, open the developer console (Ctrl+Shift+I, or Cmd+Option+I on a Mac), and include what it shows in an [issue](https://github.com/ckelsoe/obsidian-viaim-importer/issues).

## Privacy

The plugin sends nothing to its author or anyone else. It runs viaim's CLI on your computer, which talks to viaim. When **Audio** is on, the plugin downloads the audio from the temporary link viaim returns. See [PRIVACY.md](PRIVACY.md).

## Community

Questions, ideas, and general discussion happen on [Discord](https://discord.gg/gd6tKJDPj4). For anything that needs tracking, a [GitHub issue](https://github.com/ckelsoe/obsidian-viaim-importer/issues) is still the better home.

## License

[MIT](LICENSE)
