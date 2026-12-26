# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Adversarial tests for unknown CLI flags on every entry point, including `--help` / `--version`.
- Adversarial tests for truncated OLE2 sectors, cyclic DIFAT/MiniFAT chains, absurd stream sizes, short FAT chains, encrypted containers, polyglot inputs, and hostile RTF.

### Changed

- Rewrote this changelog into Keep a Changelog sections (`Added` / `Changed` / `Fixed`) covering the published history and unreleased hardening.

### Fixed

- `--help`, `-h`, `help`, `--version`, and `-v` now reject trailing unknown flags (`--bogus`, `-Z`, `--unknown=1`) with a stderr error and exit code 2.
- OLE2 parsing rejects files whose length is not a whole number of sectors, and sector reads fail closed on truncated or incomplete sectors instead of returning a partial copy.
- OLE2 regular and mini streams fail closed when the FAT/MiniFAT chain is shorter than the directory-declared stream size.
- CLI command dispatch uses a `Map` so prototype-chain tokens (`constructor`, `__proto__`, `toString`) fail closed as unknown commands instead of throwing.
- `extract` and `feedback` reject unknown flags; `--max-chars` accepts only canonical positive integers and requires a value.
- RTF extraction records `maxChars` truncation even when trailing whitespace is trimmed, and reports unbalanced groups as `partial` with `reviewRequired`.
- RTF control-word and symbol lookups, ODF MIME types, inline XML tags, and named XML entities use `Map` so untrusted `constructor` tokens cannot leak `Object.prototype` values.
- OLE2 mini-stream allocation is capped by chain length, declared size, and `maxOleStreamBytes`.
- `extractFile` opens regular files with `O_NOFOLLOW` and re-checks the open descriptor to close a symlink TOCTOU window.
- README benchmark figures now match `docs/BENCHMARK.md`.

## [0.2.0] - 2026-12-24

### Added

- Zero-telemetry offline build-age hint on interactive stderr once a build is more than 90 days old (`TOOL_RELEASE_DATE`; silent in CI, pipes, `--json`, `--quiet`, and `NO_UPDATE_NOTIFIER`; no network calls or state files).
- Explicit opt-in `update [--dry-run] [--json]` and `check-update --apply [--dry-run] [--json]` commands that upgrade global installs without a shell and never modify local `node_modules` or source checkouts.

## [0.1.1] - 2026-12-24

### Changed

- Patch release to validate npm OIDC Trusted Publishing with SLSA provenance.
- CLI `--version` reports `0.1.1`, matching `package.json`.

## [0.1.0] - 2026-12-24

### Added

- Initial release of `sovereign-legacy-office-extract`.
- Zero-dependency hardened extractors for OLE2 CFBF (`.doc`, `.xls`, `.ppt`), `.rtf`, and OpenDocument (`.odt`, `.ods`, `.odp`).
- Built-in defenses against FAT cycles, encrypted containers, RTF brace bombs, ZIP decompression bombs, path traversal, XML XXE/entity expansion, and ODS billion-cell `number-columns-repeated` bombs.
- CLI with `extract`, manual-only `check-update`, redacted `feedback`, and neutral stderr cross-hints on unsupported formats.
