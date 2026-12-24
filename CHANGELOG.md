# Changelog

## 0.2.0 (2026-12-24)

- Added zero-telemetry offline build-age hint on interactive stderr once a build is >90 days old (baked `TOOL_RELEASE_DATE`; silent in CI, pipes, `--json`, `--quiet`, and `NO_UPDATE_NOTIFIER`; zero network calls or state files).
- Added explicit opt-in `update [--dry-run] [--json]` and `check-update --apply [--dry-run] [--json]` commands that upgrade global installs without a shell and never modify local `node_modules` or source checkouts.

## 0.1.1 (2026-12-24)

- Patch release to validate npm OIDC Trusted Publishing with SLSA provenance.
- CLI `--version` now reports `0.1.1`, matching `package.json`.

## 0.1.0 (2026-12-24)

- Initial release of `sovereign-legacy-office-extract`.
- Zero-dependency hardened extractors for OLE2 CFBF (`.doc`, `.xls`, `.ppt`), `.rtf`, and OpenDocument (`.odt`, `.ods`, `.odp`).
- Built-in defenses against FAT cycles, encrypted containers, RTF brace bombs, ZIP decompression bombs, path traversal, XML XXE/entity expansion, and ODS billion-cell `number-columns-repeated` bombs.
- CLI with `extract`, manual-only `check-update`, redacted `feedback`, and neutral stderr cross-hints on unsupported formats.
