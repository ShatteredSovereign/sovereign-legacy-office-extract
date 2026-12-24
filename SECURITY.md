# Security Policy

## Reporting a Vulnerability

Please report security problems privately using GitHub's
[private vulnerability reporting](https://github.com/ShatteredSovereign/sovereign-legacy-office-extract/security/advisories/new)
for this repository. Please do not open a public issue or pull request for a vulnerability.

Include what is affected, a minimal reproduction, and expected impact. Do not include real credentials or private data.

## Scope

In scope: the code in this repository, including OLE2 CFBF cycle/sector/size guards, Word/Excel/PowerPoint binary parsing, RTF nesting-depth limits, ZIP/ODF decompression ratio/size/entry/path-traversal guards, XXE/entity-expansion rejection, ODS repeated-cell bomb guards, symlink rejection, and redaction in `feedback`.

Out of scope: limits already documented in `README.md` and `docs/BENCHMARK.md` as known gaps.

## Supported Versions

Only the latest commit on `main` is supported.
