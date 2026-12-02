# Copilot instructions for obsidian-viaim-importer

## What this repository is

An [Obsidian](https://obsidian.md) community plugin (TypeScript, esbuild bundle) that imports viaim recordings into notes. Each note holds the summary, the mind map, to-dos, extra summary versions, chapters and the transcript. Audio can go into a `-assets` folder next to the note.

- viaim has no public API. The plugin runs viaim's own command line tool, `viaim-oversea-cli`, as a child process and reads its JSON output (the CLI's default `json` output mode, not `agent`, which drops the summary).
- The shared importer logic (note writer, import runner, vault index, managed blocks, auto-sync) comes from `obsidian-recording-importer-core`, pinned to a git tag in `package.json`. This repo holds only the viaim side.
- `cli-runner.ts` starts the CLI with `execFile` (no shell), loaded by dynamic import behind `Platform.isDesktop && Platform.isDesktopApp`. `viaim-client.ts` builds the commands and maps the CLI's envelope and exit codes to typed errors. `viaim-parse.ts` turns the output into the core's recording model.
- `viaim-profile.ts` exports `VIAIM_PROFILE`, the `ServiceProfile` with `keyPrefix: 'viaim'`. Every frontmatter key and managed marker derives from it.
- `content-fingerprint.ts` stores a content hash under `viaim-content-hash`. A change counts only when the hash differs.
- `main.ts` is wiring: lifecycle, commands, settings persistence. `import-service.ts`, `rename.ts` and `audio-pipeline.ts` hold the logic.
- `settings-tab.ts` uses the declarative `getSettingDefinitions()` API. `settings.ts` holds `DEFAULT_SETTINGS` and `normalizeSettings`.

## Build, lint, test

```bash
npm run build   # tsc type-check + esbuild bundle
npm run lint    # eslint (zero warnings), prettier --check, submission pre-check, marketplace type-check
npm test        # Vitest
npx tsc --noEmit
```

All must pass. `npm run knip`, `npm run type-coverage` (100%) and `npm run test:mutation` (Stryker) are extra checks.

## Hard rules

- Never `eslint-disable` an `obsidianmd/*` rule. Comply instead. Any other allowed disable carries a `-- reason`.
- No `as any`. No non-null assertions (`x!`); tests use `at()` / `defined()` from `__tests__/helpers/checked.ts`. Missing types go in `types.d.ts`.
- No regex lookbehind (`(?<=`, `(?<!`).
- No bare `moment` imported from `obsidian`. Use `Date`/`Intl`.
- No `require()` in shipped source. Node built-ins only through `await import(...)` behind `Platform.isDesktop && Platform.isDesktopApp`.
- No `!important` in `styles.css`, no inline `style` attributes, no `innerHTML`/`outerHTML` writes. Use `createDiv`/`createSpan`.
- Popout-safe DOM: `activeDocument`/`activeWindow` or the element's own document, never a captured global `document`.
- `isDesktopOnly` is true: the plugin cannot work without running the CLI.
- UI strings in sentence case. No "command" in command ids or names. Settings headings never say "settings", "options", "general" or the plugin name.
- Every value read from `data.json` goes through `normalizeSettings` before use.
- Writes to an existing note use `vault.process(file, fn)`, never `read` then `modify`.
- Tests use `vi.*`, not `jest.*`. Never remove, skip or weaken a test to make CI pass.
- No em dashes in prose or comments. README is public: no CI or release internals.

## Plugin-specific pitfalls

- Never run a CLI command that writes. Allowed: `version`, `auth status`, `auth web-login` (only from the Sign in button), `record list`, `record listen list`, `record detail`, `record summary version-detail`. A test asserts no write verb appears in any command the client runs. Never add `auth logout`, `cache clear`, `update`, `share`, `title`, `speaker` or any `space`/`address` write.
- Run the CLI with `execFile` and an argument array. Never through a shell, never with a command string built from data.
- Every command starts with `--lang en`, so error text is stable and the version-mismatch retry can match it.
- The plugin never reads, stores or logs the viaim sign-in. The CLI keeps it in `~/.viaim-oversea-cli/`.
- Obsidian launched from the Dock has no shell PATH. Run the CLI by full path: the setting, else `defaultCliPath()`.
- "Record version and detail do not match" (exit 4) is transient and retried with `RETRY_DELAYS_MS`. Business code 41 is rate limiting: do not retry it in a loop.
- `record_type` -1 (uploaded documents) is not a recording and is left out of the list.
- Stored names never change once notes exist: `keyPrefix`, `pluginId`, `FINGERPRINT_KEY`. Renaming one orphans users' notes.
- `VIAIM_PROFILE` sets `protectUnownedNotes: true`. A note at the target path without a `viaim-id` is the user's own: write beside it, never over it.
- Only the text between the managed markers is plugin-owned. User text outside them must survive a re-import.
- Summary versions sit under the note's own `## <name>` heading, so their headings are demoted with `demoteHeadings` to start at `###`.
- A fix that belongs in shared importer logic goes into `obsidian-recording-importer-core`, not a local copy.
- The settings footer (`Version | GitHub | Discord | Report issues`) uses a flex gap; each `|` sits in one nowrap span with its link. `DISCORD_URL` stays a never-expiring `discord.gg` invite.
- Every timer in a modal or view is held in a field and cleared on close.
- Catch blocks show a Notice and log the original error with `console.error`. Never drop the caught error.
