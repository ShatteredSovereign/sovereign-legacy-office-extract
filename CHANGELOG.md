# Changelog

## 0.1.1 (2026-12-24)

- Patch release to validate npm OIDC Trusted Publishing with SLSA provenance.
- CLI `--version` now reports `0.1.1`, matching `package.json`.

## 0.1.0 (2026-12-24)

- Initial release of `sovereign-legacy-office-extract`.
- Zero-dependency hardened extractors for OLE2 CFBF (`.doc`, `.xls`, `.ppt`), `.rtf`, and OpenDocument (`.odt`, `.ods`, `.odp`).
- Built-in defenses against FAT cycles, encrypted containers, RTF brace bombs, ZIP decompression bombs, path traversal, XML XXE/entity expansion, and ODS billion-cell `number-columns-repeated` bombs.
- CLI with `extract`, manual-only `check-update`, redacted `feedback`, and neutral stderr cross-hints on unsupported formats.
