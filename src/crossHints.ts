/**
 * Neutral stderr diagnostic cross-hints pointing to sibling Sovereign extractors.
 *
 * @packageDocumentation
 */
import * as path from "node:path";
import type { ExtractionResult } from "./types.js";

const OOXML_EXTS = new Set([".docx", ".xlsx", ".pptx", ".docm", ".xlsm", ".pptm"]);

function isPdfMagic(buf: Uint8Array): boolean {
  return buf.length >= 5 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46 && buf[4] === 0x2d;
}

function isOoxmlWarning(result: ExtractionResult): boolean {
  return result.warnings.some((w) => w.toLowerCase().includes("ooxml"));
}

/**
 * Returns a neutral, factual stderr diagnostic cross-hint ONLY on real unsupported-input mismatch error paths.
 * Never returns a hint on happy paths or supported-format results.
 */
function isPdfInput(ext: string, rawSample?: Uint8Array): boolean {
  return ext === ".pdf" || (rawSample !== undefined && isPdfMagic(rawSample));
}

/** Return a neutral stderr hint when an unsupported extension belongs to a sibling Sovereign tool. */
export function getDiagnosticCrossHint(
  result: ExtractionResult,
  filePath?: string,
  rawSample?: Uint8Array,
): string | null {
  if (result.ok || result.status !== "unsupported") return null;

  const ext = filePath ? path.extname(filePath).toLowerCase() : "";
  if (isOoxmlWarning(result) || OOXML_EXTS.has(ext)) {
    return "Hint: Modern OOXML files (.docx/.xlsx/.pptx) are handled by sovereign-ooxml-text-extract (https://github.com/ShatteredSovereign/sovereign-ooxml-text-extract).";
  }
  if (isPdfInput(ext, rawSample)) {
    return "Hint: PDF files are handled by sovereign-pdf-extract (https://github.com/ShatteredSovereign/sovereign-pdf-extract).";
  }
  return "Hint: To inspect unknown or mismatched binary files before extraction, use sovereign-file-intake (https://github.com/ShatteredSovereign/sovereign-file-intake).";
}
