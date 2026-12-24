# Benchmark & Hostile Stress-Test Report

Reproducible seeded benchmark (`seed = 20261224`) exercising **1,800** synthetic genuine and hostile legacy Office (`.doc`, `.xls`, `.ppt`), `.rtf`, and OpenDocument (`.odt`, `.ods`, `.odp`) buffers.

## Reproduce

```sh
npm run build
npm run benchmark
```

## Headline Results

- **Environment**: Node v24.24.0 on linux (x64)
- **Corpus**: 1,800 files (1,050 genuine across 7 formats + 750 hostile/mismatch across 8 classes)
- **Total wall time**: 77.2 ms (**23,330 files/sec**)
- **Per-file latency**: p50 0.021 ms | p95 0.065 ms | p99 0.26 ms
- **Peak RSS**: 96.1 MiB
- **Unhandled crashes**: **0**

## Outcome Breakdown

| Status | Count |
| --- | ---: |
| `extracted` | 1050 |
| `partial` (damaged CLX fallback, `reviewRequired: true`) | 100 |
| `encrypted` (FIB `fEncrypted`, BIFF `FILEPASS`) | 100 |
| `rejected` (FAT cycle, RTF brace bomb, ODS billion-cell bomb, XXE/entity bomb, ZIP bomb) | 475 |
| `unsupported` (disguised OOXML/PDF -> stderr cross-hints) | 75 |
| Unhandled exceptions | 0 |

## Corpus Categories

| Category | Files | Observed Status |
| --- | ---: | --- |
| `damaged-doc-partial` | 100 | `partial` |
| `disguised-ooxml-pdf` | 75 | `unsupported` |
| `encrypted-office` | 100 | `encrypted` |
| `odf-xxe-entity-bomb` | 100 | `rejected` |
| `odf-zip-bomb` | 75 | `rejected` |
| `ods-billion-cell-bomb` | 100 | `rejected` |
| `ole2-fat-cycle` | 100 | `rejected` |
| `rtf-brace-bomb` | 100 | `rejected` |
| `valid-doc` | 150 | `extracted` |
| `valid-odp` | 150 | `extracted` |
| `valid-ods` | 150 | `extracted` |
| `valid-odt` | 150 | `extracted` |
| `valid-ppt` | 150 | `extracted` |
| `valid-rtf` | 150 | `extracted` |
| `valid-xls` | 150 | `extracted` |

## Known Limits

- Word 95 (`.doc`), Excel BIFF5 (`.xls`), and password-encrypted Office/ODF containers are intentionally not decrypted or reconstructed beyond documented safe handling (`encrypted` or bounded `partial` fallback with `reviewRequired: true`).
- Embedded macros, OLE objects, images, and charts are intentionally not executed or OCR'd.
