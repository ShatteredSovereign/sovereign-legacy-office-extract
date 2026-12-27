# Architecture

`sovereign-legacy-office-extract` is a zero-dependency extractor for legacy Office and OpenDocument formats (`.doc`, `.xls`, `.ppt`, `.rtf`, `.odt`, `.ods`, `.odp`) with bounded memory, cycle-safe OLE2 parsing, and XXE/zip-bomb defenses.

## Layer Rules

- **Library core (`src/index.ts`, `src/extract.ts`, `src/ole2.ts`, `src/zip.ts`, `src/doc.ts`, `src/xls*.ts`, `src/ppt.ts`, `src/rtf.ts`, `src/odf*.ts`, `src/encoding.ts`, `src/format.ts`, `src/crossHints.ts`, `src/checkUpdate.ts`, `src/changelog*.ts`, `src/whatsNewState.ts`, `src/safePath.ts`, `src/feedback.ts`, `src/types.ts`)**: Pure library modules. Never import `src/cli.ts` or call `process.exit()`.
- **CLI shell (`src/cli.ts`, `src/bin.ts`, `src/checkUpdateCli.ts`, `src/whatsNewCli.ts`, `src/updateCommand.ts`)**: Argument parsing, I/O, exit codes, and executable entry point. `check-update` and `whats-new` are offline and user-initiated.

## Data Flow

1. **Format Detection (`src/extract.ts`)**: Inspects magic bytes (OLE2, ZIP/ODF, RTF) and enforces file-size limits.
2. **Container Parsing (`src/ole2.ts`, `src/zip.ts`)**: Cycle-safe CFBF/FAT/MiniFAT reader and bounded ZIP reader with path-traversal and ratio guards.
3. **Format Extractors (`src/doc.ts`, `src/xls.ts` + `src/xlsBiff.ts`, `src/ppt.ts`, `src/rtf.ts`, `src/odf.ts` + `src/odfXml.ts`)**: Decode text, sheets, and slides within character/cell/nesting caps.
4. **Formatting & Diagnostics (`src/format.ts`, `src/crossHints.ts`)**: Formats JSON/text output and neutral diagnostic cross-hints for sibling formats.
