# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Release notes are grouped as **Features**, **Bug fixes**, and **Tax-law updates**.
This extractor does not compute tax; Tax-law updates records statutory-document
handling only.

## [Unreleased]

### Features

- Offline, user-initiated `check-update` compares the installed version to local `CHANGELOG.md` or a `--changelog` / `--manifest` file and prints a multi-version delta grouped by Features, Bug fixes, and Tax-law updates.
- Dismissible first-launch `whats-new` / `whats-new --dismiss` stores last-seen state in a user-chosen `--state` path and refuses vault, secret, symlink, and file-as-parent locations.
- CLI help and package metadata identify this tool as part of the Sovereign Suite for Grok Build and BYOK-only (Bring Your Own Key).

### Bug fixes

- Unknown flags, missing option values, extra positionals, and invalid subcommands fail closed with a stderr usage error and exit code 2.
- `feedback --title`, `--summary`, and `--logs` require a value instead of silently ignoring a missing argument.

### Tax-law updates

- None. This package extracts document text and does not implement tax-law calculations.

## [0.2.0] - 2026-12-24

### Features

- Zero-telemetry offline build-age hint on interactive stderr once a build is more than 90 days old (`TOOL_RELEASE_DATE`; silent in CI, pipes, `--json`, `--quiet`, and `NO_UPDATE_NOTIFIER`; no network calls or state files).
- Explicit opt-in `update [--dry-run] [--json]` upgrades global installs without a shell and never modifies local `node_modules` or source checkouts.

### Bug fixes

- None in this release.

### Tax-law updates

- None. This package extracts document text and does not implement tax-law calculations.

## [0.1.1] - 2026-12-24

### Features

- None in this release.

### Bug fixes

- Patch release to validate npm OIDC Trusted Publishing with SLSA provenance.
- CLI `--version` reports `0.1.1`, matching `package.json`.

### Tax-law updates

- None. This package extracts document text and does not implement tax-law calculations.

## [0.1.0] - 2026-12-24

### Features

- Initial release of `sovereign-legacy-office-extract`.
- Zero-dependency hardened extractors for OLE2 CFBF (`.doc`, `.xls`, `.ppt`), `.rtf`, and OpenDocument (`.odt`, `.ods`, `.odp`).
- Built-in defenses against FAT cycles, encrypted containers, RTF brace bombs, ZIP decompression bombs, path traversal, XML XXE/entity expansion, and ODS billion-cell `number-columns-repeated` bombs.
- CLI with `extract`, manual-only `check-update`, redacted `feedback`, and neutral stderr cross-hints on unsupported formats.

### Bug fixes

- None in this release.

### Tax-law updates

- None. This package extracts document text and does not implement tax-law calculations.
