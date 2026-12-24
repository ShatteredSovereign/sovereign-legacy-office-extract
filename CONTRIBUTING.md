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
| `src/checkUpdate.ts` | Manual-only npm registry update check. |
| `src/format.ts` | Deterministic text and JSON formatters. |
| `src/cli.ts`, `src/bin.ts` | Argument parsing, command dispatch, and executable entry point. |

## Standards

- Deep, cohesive modules with strict TypeScript (no `any`, explicit return types, `import type`).
- Zero runtime dependencies.
- Unit, integration, stress, and red-team tests for every feature and security boundary.
