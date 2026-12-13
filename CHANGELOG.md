# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.0] - 2026-12-13

viaim Importer is now stable. Version 1.0.0 brings one fix; nothing else changes in use.

### Fixed

- **Audio missing after a sign-in problem during an import.** When your viaim sign-in expired while the plugin fetched a recording's audio, the note was saved without its audio, and no later sync or import brought the audio in. The note is now marked for update: after you fix the sign-in, automatic sync imports it again with its audio, and the import window lists it as an update.

### Changed

- Uses version 0.3.3 of the shared recording importer library.

## [0.1.0] - 2026-12-03

### Added

- Import viaim recordings into notes through viaim's command line tool, `viaim-oversea-cli`: summary, mind map, to-dos, extra summary versions (such as highlights), and the transcript with speakers, timestamps and chapters from the real-time summary.
- Optional audio download into a `-assets` folder next to the note.
- Sign in and check the connection from the settings. The plugin never sees the viaim sign-in.
- Import window with New, Imported and Update available badges, filters and an ignore list.
- Automatic sync of new and changed recordings, with a content check so a recording that only looks changed leaves its note alone.
- Rename an imported recording together with its `-assets` folder.
