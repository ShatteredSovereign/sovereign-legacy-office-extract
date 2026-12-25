/**
 * Top-level format dispatch for DOC, XLS, PPT, RTF, and ODF documents.
 *
 * @packageDocumentation
 */
import { constants as fsConstants } from "node:fs";
import * as fs from "node:fs/promises";
import { extractDoc } from "./doc.js";
import { detectOdfFormat, extractOdf } from "./odf.js";
import { isOle2Buffer, parseOle2 } from "./ole2.js";
import { extractPpt } from "./ppt.js";
import { extractRtf, isRtfBuffer } from "./rtf.js";
import { resolveLimits, type ExtractionResult, type ExtractOptions, type ResolvedLimits } from "./types.js";
import { extractXls } from "./xls.js";
import { isZipBuffer, openZip } from "./zip.js";

function isPdfBuffer(buf: Uint8Array): boolean {
  return buf.length >= 5 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46 && buf[4] === 0x2d;
}

function makeFailure(
  status: ExtractionResult["status"],
  warning: string,
  bytesRead: number,
  startMs: number,
): ExtractionResult {
  return {
    ok: false,
    format: "unknown",
    status,
    reviewRequired: true,
    warnings: [warning],
    text: "",
    stats: {
      bytesRead,
      charsExtracted: 0,
      truncated: false,
      durationMs: Math.max(0, performance.now() - startMs),
    },
  };
}

function extractOle2Buffer(buf: Uint8Array, limits: ResolvedLimits, startMs: number): ExtractionResult {
  const parsed = parseOle2(buf, limits);
  if (!parsed.ok) return makeFailure("rejected", parsed.reason, buf.length, startMs);
  const { container } = parsed;
  if (container.hasStream("EncryptedPackage") || container.hasStream("EncryptionInfo")) {
    return makeFailure("encrypted", "OLE2 container is encrypted (EncryptedPackage/EncryptionInfo stream present).", buf.length, startMs);
  }
  if (container.hasStream("WordDocument")) return extractDoc(container, buf.length, limits, startMs);
  if (container.hasStream("Workbook") || container.hasStream("Book")) return extractXls(container, buf.length, limits, startMs);
  if (container.hasStream("PowerPoint Document")) return extractPpt(container, buf.length, limits, startMs);
  return makeFailure("unsupported", "OLE2 container does not contain a recognized Word, Excel, or PowerPoint stream.", buf.length, startMs);
}

function extractZipBuffer(buf: Uint8Array, limits: ResolvedLimits, startMs: number): ExtractionResult {
  const zip = openZip(buf, limits);
  if (!zip.ok) return makeFailure("rejected", zip.reason, buf.length, startMs);
  const { archive } = zip;
  const odfFmt = detectOdfFormat(archive);
  if (odfFmt) return extractOdf({ archive, format: odfFmt, bytesRead: buf.length, limits, startMs });
  const isOoxml =
    archive.hasEntry("[Content_Types].xml") &&
    archive.entries.some((e) => e.name.startsWith("word/") || e.name.startsWith("xl/") || e.name.startsWith("ppt/"));
  if (isOoxml) {
    return makeFailure("unsupported", "Input is a modern OOXML archive (.docx/.xlsx/.pptx), not a legacy Office or OpenDocument file.", buf.length, startMs);
  }
  return makeFailure("unsupported", "ZIP archive is not a recognized OpenDocument (.odt/.ods/.odp) file.", buf.length, startMs);
}

/**
 * Extracts text (and structured sheets/slides) from an in-memory buffer of a legacy Office, RTF, or OpenDocument file.
 */
export function extractBuffer(buf: Uint8Array, options: ExtractOptions = {}): ExtractionResult {
  const startMs = performance.now();
  const limits = resolveLimits(options.limits);
  if (buf.length === 0) return makeFailure("unsupported", "Input buffer is empty.", 0, startMs);
  if (buf.length > limits.maxBytes) {
    return makeFailure("rejected", `Input size (${buf.length} bytes) exceeds maxBytes limit (${limits.maxBytes}).`, buf.length, startMs);
  }
  if (isRtfBuffer(buf)) return extractRtf(buf, limits, startMs);
  if (isOle2Buffer(buf)) return extractOle2Buffer(buf, limits, startMs);
  if (isZipBuffer(buf)) return extractZipBuffer(buf, limits, startMs);
  if (isPdfBuffer(buf)) {
    return makeFailure("unsupported", "Input is a PDF document, not a legacy Office, RTF, or OpenDocument file.", buf.length, startMs);
  }
  return makeFailure("unsupported", "Unrecognized or unsupported binary/text format.", buf.length, startMs);
}

/**
 * Safely reads a regular (non-symlink) file within maxBytes and extracts its text.
 */
async function openRegularFile(filePath: string, maxBytes: number, startMs: number): Promise<Uint8Array | ExtractionResult> {
  const lst = await fs.lstat(filePath);
  if (lst.isSymbolicLink()) return makeFailure("rejected", "Refused to read symbolic link.", 0, startMs);
  if (!lst.isFile()) return makeFailure("rejected", "Path is not a regular file.", 0, startMs);
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  const fh = await fs.open(filePath, flags);
  try {
    const st = await fh.stat();
    if (!st.isFile()) return makeFailure("rejected", "Path is not a regular file.", 0, startMs);
    if (st.size > maxBytes) {
      return makeFailure("rejected", `File size (${st.size} bytes) exceeds maxBytes limit (${maxBytes}).`, 0, startMs);
    }
    return new Uint8Array(await fh.readFile());
  } finally {
    await fh.close();
  }
}

/** Safely reads a regular (non-symlink) file within maxBytes and extracts its text. */
export async function extractFile(filePath: string, options: ExtractOptions = {}): Promise<ExtractionResult> {
  const startMs = performance.now();
  const limits = resolveLimits(options.limits);
  const opened = await openRegularFile(filePath, limits.maxBytes, startMs);
  if (!(opened instanceof Uint8Array)) return opened;
  return extractBuffer(opened, { ...options, fileName: options.fileName ?? filePath });
}
