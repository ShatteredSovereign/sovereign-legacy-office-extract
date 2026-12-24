# sovereign-legacy-office-extract

[![npm version](https://img.shields.io/npm/v/sovereign-legacy-office-extract.svg)](https://www.npmjs.com/package/sovereign-legacy-office-extract)

Zero-dependency, hardened text extractor for legacy Office (`.doc`, `.xls`, `.ppt`), `.rtf`, and OpenDocument (`.odt`, `.ods`, `.odp`) files in Node.js.

![Terminal demo of sovereign-legacy-office-extract](docs/demo.gif)

## Why

Legacy Office binaries and OpenDocument archives are common in accounting, legal, and archival workflows — and notoriously hostile to naive parsers. `sovereign-legacy-office-extract` parses OLE2 CFBF containers, Word 97-2003 FIB + CLX piece tables, Excel BIFF8 workbooks, PowerPoint binary record trees, RTF state machines, and OpenDocument ZIP/XML archives clean-room using only Node.js built-ins (`node:zlib`, `node:fs`).

Every extraction returns a deterministic, bounded result contract (`extracted`, `partial`, `encrypted`, `unsupported`, or `rejected`) with explicit `reviewRequired` flags and configurable safety caps.

## Security & Hardening

- **OLE2 CFBF (`.doc`, `.xls`, `.ppt`)**: Cycle detection across DIFAT, FAT, mini-FAT, directory, and stream chains; sector-count and stream-size caps; encrypted-container detection (`EncryptedPackage`, FIB `fEncrypted`, BIFF `FILEPASS`, `EncryptedSummary`, `CryptSession10Container`).
- **Legacy `.doc`**: Word 97-2003 FIB + `0Table`/`1Table` CLX piece table (`PlcPcd`) Unicode/CP1252 extraction, with a bounded fallback flagged `status: "partial"` and `reviewRequired: true` if the piece table is damaged.
- **Legacy `.xls`**: BIFF8 `BOUNDSHEET`, `SST` + `CONTINUE`, `LABELSST`, `LABEL`, `NUMBER`, `RK`, `MULRK`, `FORMULA` cached values, and `BOOLERR` with row/cell caps.
- **Legacy `.ppt`**: `PowerPoint Document` `TextCharsAtom` (`0x0FA0`) and `TextBytesAtom` (`0x0FA8`) slide extraction with record nesting-depth caps.
- **`.rtf`**: Hardened state-machine parser handling `\par`/`\line`/`\tab`, `\uN` + `\ucN`, `\'hh` CP1252 hex escapes, `\binN` runs, and destination skipping (`\*`, `\fonttbl`, `\colortbl`, `\stylesheet`, `\pict`, `\object`), with strict brace-nesting caps against RTF brace bombs.
- **OpenDocument (`.odt`, `.ods`, `.odp`)**: Hardened ZIP + XML parser with decompression ratio/size/entry caps, path-traversal guards, XXE/`<!DOCTYPE>`/`<!ENTITY>` rejection, and strict `table:number-columns-repeated` / `table:number-rows-repeated` guards against ODS billion-cell bombs.
- **File safety**: `extractFile` rejects symbolic links, non-regular files, and files exceeding `maxBytes`.

## Benchmark Summary

Seeded stress-test (`npm run benchmark`) across **1,800** genuine and hostile files (1,050 valid across all 7 formats + 750 hostile/mismatch across 8 attack classes):

- **Throughput**: **29,397 files/sec** (61.2 ms total)
- **Latency**: p50 **0.017 ms** | p95 **0.049 ms** | p99 **0.158 ms**
- **Peak RSS**: 104.4 MiB | **Unhandled crashes**: **0**
- **Hostile detections**: 100 FAT cycles, 100 RTF brace bombs, 100 ODS billion-cell bombs, 100 XXE/entity bombs, 75 ZIP bombs, 100 encrypted containers, 100 damaged-CLX partial fallbacks, and 75 disguised OOXML/PDF mismatches.

See the full reproducible report in [`docs/BENCHMARK.md`](docs/BENCHMARK.md).

## Install

Requires Node.js `>= 22.12.0`.

```sh
npm install sovereign-legacy-office-extract
```

Or run the CLI without installing:

```sh
npx sovereign-legacy-office-extract extract report.doc
```

## CLI Usage

```sh
# Extract human-readable text
sovereign-legacy-office-extract extract report.doc

# Machine-readable JSON output with character cap
sovereign-legacy-office-extract extract ledger.xls --json --max-chars 50000

# Manual-only npm update check (never runs automatically)
sovereign-legacy-office-extract check-update

# Explicit opt-in self-update (global installs only; local/npx prints the exact upgrade command)
sovereign-legacy-office-extract update --dry-run
sovereign-legacy-office-extract update

# Generate a redacted GitHub bug report or feature request URL
sovereign-legacy-office-extract feedback --bug --summary "Details here"
sovereign-legacy-office-extract feedback --feature --summary "Proposal here"
```

On unsupported modern Office (`.docx`/`.xlsx`/`.pptx`), `.pdf`, or unknown binary inputs, the CLI emits a single neutral diagnostic cross-hint to `stderr` (never `stdout` or JSON) pointing to the matching sibling tool.

## Library API

```ts
import { extractFile, extractBuffer } from "sovereign-legacy-office-extract";

const result = await extractFile("./ledger.xls", {
  limits: {
    maxBytes: 25 * 1024 * 1024,
    maxChars: 500_000,
    maxNestingDepth: 128,
    maxRepeatedCells: 256,
  },
});

if (result.ok) {
  console.log(result.format, result.status, result.text);
  if (result.sheets) console.log(result.sheets.length, "sheets");
  if (result.slides) console.log(result.slides.length, "slides");
}
```

## Known Limits

- Password-encrypted Office/ODF files are detected and returned as `status: "encrypted"` with `reviewRequired: true`; decryption is intentionally out of scope.
- Word 95 (`.doc`) and Excel BIFF5 (`.xls`) are not reconstructed beyond bounded fallback/rejection.
- Embedded macros, OLE objects, images, and charts are not executed or OCR'd.

## Sovereign Document Suite

Part of the zero-dependency document pipeline at [github.com/ShatteredSovereign](https://github.com/ShatteredSovereign):

- [`sovereign-file-intake`](https://github.com/ShatteredSovereign/sovereign-file-intake) — magic-byte sniffing, polyglot & mismatch routing
- [`sovereign-ooxml-text-extract`](https://github.com/ShatteredSovereign/sovereign-ooxml-text-extract) — modern `.docx`, `.xlsx`, `.pptx` extraction
- [`sovereign-pdf-extract`](https://github.com/ShatteredSovereign/sovereign-pdf-extract) — hardened PDF text extraction

## Security & Contributing

- Report vulnerabilities privately via [`SECURITY.md`](SECURITY.md).
- Contribution setup and module layout are in [`CONTRIBUTING.md`](CONTRIBUTING.md).
- Release history is in [`CHANGELOG.md`](CHANGELOG.md).
- Like this tool? Star it on [GitHub](https://github.com/ShatteredSovereign/sovereign-legacy-office-extract) or run `sovereign-legacy-office-extract feedback --feature`.

## License

MIT
