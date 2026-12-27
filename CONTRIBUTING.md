# Contributing

## Setup

```sh
npm ci
npm run verify
npm run smoke
```

`verify` runs TypeScript strict typechecking, ESLint (zero warnings), Vitest with coverage thresholds, and the production build.

## Module Layout

| File | Responsibility |
| --- | --- |
| `src/index.ts` | Public library entry point. |
| `src/types.ts` | Public TypeScript contracts and default safety limits. |
| `src/encoding.ts` | CP1252 and UTF-16LE decoders plus bounded text normalization. |
| `src/ole2.ts` | Hardened OLE2 CFBF container parser with cycle, sector, and encryption checks. |
| `src/doc.ts` | Word 97-2003 FIB + CLX piece table (`PlcPcd`) extractor with bounded partial fallback. |
| `src/xls.ts` | Excel BIFF8 record parser (`BOUNDSHEET`, `SST`, `CONTINUE`, cell records). |
| `src/ppt.ts` | PowerPoint binary record tree extractor (`TextCharsAtom`, `TextBytesAtom`, slides). |
| `src/rtf.ts` | Hardened RTF state-machine parser with destination skipping and brace-depth limits. |
| `src/zip.ts` | Bounded ZIP reader with zip-bomb ratio/size/entry caps and path-traversal guards. |
| `src/odf.ts` | Hardened OpenDocument (`.odt`, `.ods`, `.odp`) XML extractor with XXE and repeated-cell guards. |
| `src/extract.ts` | Format detection, symlink-safe file reading, and unified extraction entry points. |
| `src/crossHints.ts` | Neutral stderr diagnostic cross-hints on real mismatch error paths only. |
| `src/feedback.ts` | Secret/path redaction and pre-filled GitHub issue URL builder. |
| `src/checkUpdate.ts` | Library npm registry lookup used only by explicit `update`. |
| `src/changelogParse.ts`, `src/changelogDelta.ts`, `src/changelogLoad.ts` | Offline Keep a Changelog parser, multi-version delta, and local file load. |
| `src/whatsNewState.ts`, `src/whatsNewCli.ts`, `src/safePath.ts` | Dismissible What's New state and vault/symlink/file-as-parent path guards. |
| `src/format.ts` | Deterministic text and JSON formatters. |
| `src/cli.ts`, `src/bin.ts`, `src/cliIo.ts` | Argument parsing, command dispatch, shared I/O, and executable entry point. |
| `src/checkUpdateCli.ts`, `src/whatsNewCli.ts` | Offline `check-update` and dismissible `whats-new` commands. |

## Standards

- Deep, cohesive modules with strict TypeScript (no `any`, explicit return types, `import type`).
- Zero runtime dependencies.
- Unit, integration, stress, and red-team tests for every feature and security boundary.
