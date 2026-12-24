/**
 * Binary Word 97-2003 (.doc) FIB/CLX piece-table text extractor.
 *
 * @packageDocumentation
 */
import { decodeCp1252, decodeUtf16Le, normalizeAndCapText } from "./encoding.js";
import type { Ole2Container } from "./ole2.js";
import type { ExtractionResult, ResolvedLimits } from "./types.js";

interface FibInfo {
  readonly encrypted: boolean;
  readonly tableStreamName: "0Table" | "1Table";
  readonly ccpText: number;
  readonly fcClx: number;
  readonly lcbClx: number;
}

function readFibClx(view: DataView, byteLength: number, fcLcbCountOff: number): { fcClx: number; lcbClx: number } {
  if (fcLcbCountOff + 2 > byteLength) return { fcClx: 0, lcbClx: 0 };
  const cbRgFcLcb = view.getUint16(fcLcbCountOff, true);
  const clxOff = fcLcbCountOff + 2 + 33 * 8;
  const CLX_FIB_INDEX = 33;
  if (cbRgFcLcb <= CLX_FIB_INDEX || clxOff + 8 > byteLength) return { fcClx: 0, lcbClx: 0 };
  return { fcClx: view.getUint32(clxOff, true), lcbClx: view.getUint32(clxOff + 4, true) };
}

function parseFib(wordDoc: Uint8Array): FibInfo | null {
  if (wordDoc.length < 0x1aa) return null;
  const view = new DataView(wordDoc.buffer, wordDoc.byteOffset, wordDoc.byteLength);
  const wIdent = view.getUint16(0, true);
  if (wIdent !== 0xa5ec && wIdent !== 0xa5dc) return null;

  const flags = view.getUint16(10, true);
  const encrypted = (flags & 0x0100) !== 0;
  const tableStreamName = (flags & 0x0200) !== 0 ? "1Table" : "0Table";

  const lwStart = 34 + view.getUint16(32, true) * 2;
  if (lwStart + 2 > wordDoc.length) return { encrypted, tableStreamName, ccpText: 0, fcClx: 0, lcbClx: 0 };
  const cslw = view.getUint16(lwStart, true);
  const fibRgLwStart = lwStart + 2;
  const ccpText = fibRgLwStart + 16 <= wordDoc.length ? view.getUint32(fibRgLwStart + 12, true) : 0;
  const clx = readFibClx(view, wordDoc.length, fibRgLwStart + cslw * 4);
  return { encrypted, tableStreamName, ccpText, ...clx };
}

function cleanWordChars(raw: string): string {
  let out = "";
  let inFieldCode = false;
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code === 0x13) {
      inFieldCode = true;
    } else if (code === 0x14 || code === 0x15) {
      inFieldCode = false;
    } else if (!inFieldCode) {
      out += mapWordChar(code, raw[i] ?? "");
    }
  }
  return out;
}

function mapWordChar(code: number, ch: string): string {
  if (code === 0x0d || code === 0x0b || code === 0x0c) return "\n";
  if (code === 0x07) return "\t";
  if (code === 0x09 || code === 0x0a) return ch;
  if (code < 0x20) return "";
  return ch;
}

interface PlcPcdSpec {
  readonly wordDoc: Uint8Array;
  readonly tableStream: Uint8Array;
  readonly plcStart: number;
  readonly lcbPcdt: number;
  readonly ccpText: number;
  readonly maxChars: number;
}

function decodePiece(
  wordDoc: Uint8Array,
  fcRaw: number,
  charCount: number,
): string | null {
  const isCompressed = (fcRaw & 0x40000000) !== 0;
  const byteOff = isCompressed ? (fcRaw & 0x3fffffff) >>> 1 : fcRaw & 0x3fffffff;
  if (byteOff >= wordDoc.length) return null;
  const byteLen = isCompressed ? charCount : charCount * 2;
  const end = Math.min(wordDoc.length, byteOff + byteLen);
  return isCompressed ? decodeCp1252(wordDoc, byteOff, end) : decodeUtf16Le(wordDoc, byteOff, end);
}

function decodePlcPcd(spec: PlcPcdSpec): string | null {
  const view = new DataView(spec.tableStream.buffer, spec.tableStream.byteOffset, spec.tableStream.byteLength);
  const pieceCount = (spec.lcbPcdt - 4) / 12;
  const pcdBase = spec.plcStart + (pieceCount + 1) * 4;
  const chunks: string[] = [];
  let totalChars = 0;
  const limit = spec.ccpText > 0 ? Math.min(spec.ccpText, spec.maxChars + 1) : spec.maxChars + 1;

  for (let i = 0; i < pieceCount && totalChars < limit; i++) {
    const cpStart = view.getUint32(spec.plcStart + i * 4, true);
    const cpEnd = view.getUint32(spec.plcStart + (i + 1) * 4, true);
    if (cpEnd <= cpStart) continue;
    const fcRaw = view.getUint32(pcdBase + i * 8 + 2, true);
    const piece = decodePiece(spec.wordDoc, fcRaw, Math.min(cpEnd - cpStart, limit - totalChars));
    if (piece === null) return null;
    chunks.push(piece);
    totalChars += piece.length;
  }
  return cleanWordChars(chunks.join(""));
}

function findPcdtInClx(tableStream: Uint8Array, start: number, end: number): { plcStart: number; lcbPcdt: number } | null {
  const view = new DataView(tableStream.buffer, tableStream.byteOffset, tableStream.byteLength);
  let pos = start;
  const MAX_CLX_GRPPRL_SKIP = 1024;
  for (let guard = 0; guard < MAX_CLX_GRPPRL_SKIP && pos < end; guard++) {
    const clxt = tableStream[pos] ?? 0;
    if (clxt === 0x01) {
      if (pos + 3 > end) return null;
      pos += 3 + view.getUint16(pos + 1, true);
      continue;
    }
    if (clxt !== 0x02 || pos + 5 > end) return null;
    const lcbPcdt = view.getUint32(pos + 1, true);
    const plcStart = pos + 5;
    if (lcbPcdt < 16 || (lcbPcdt - 4) % 12 !== 0 || plcStart + lcbPcdt > end) return null;
    return { plcStart, lcbPcdt };
  }
  return null;
}

function extractPiecesFromClx(
  wordDoc: Uint8Array,
  tableStream: Uint8Array,
  fib: FibInfo,
  maxChars: number,
): string | null {
  if (fib.lcbClx < 5 || fib.fcClx + fib.lcbClx > tableStream.length) return null;
  const pcdt = findPcdtInClx(tableStream, fib.fcClx, fib.fcClx + fib.lcbClx);
  if (pcdt === null) return null;
  return decodePlcPcd({
    wordDoc,
    tableStream,
    plcStart: pcdt.plcStart,
    lcbPcdt: pcdt.lcbPcdt,
    ccpText: fib.ccpText,
    maxChars,
  });
}

function isPrintableAscii(b: number): boolean {
  return (b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d;
}

function flushRun(cur: string, runs: string[]): number {
  const trimmed = cur.trim();
  if (trimmed.length < 4) return 0;
  runs.push(trimmed);
  return cur.length;
}

function fallbackScanWordDoc(wordDoc: Uint8Array, maxChars: number): string {
  const scanStart = Math.min(512, wordDoc.length);
  const runs: string[] = [];
  let cur = "";
  let total = 0;
  for (let i = scanStart; i < wordDoc.length && total < maxChars; i++) {
    const b = wordDoc[i] ?? 0;
    if (isPrintableAscii(b)) {
      cur += String.fromCharCode(b);
    } else {
      total += flushRun(cur, runs);
      cur = "";
    }
  }
  if (total < maxChars) flushRun(cur, runs);
  return runs.join("\n");
}

/**
 * Extracts text from a legacy Word 97-2003 (.doc) OLE2 container.
 */
function tryExtractDocPieces(
  container: Ole2Container,
  wordDoc: Uint8Array,
  fib: FibInfo | null,
  maxChars: number,
): string | null {
  if (!fib) return null;
  const tableStream = container.readStream(fib.tableStreamName);
  if (!tableStream) return null;
  return extractPiecesFromClx(wordDoc, tableStream, fib, maxChars);
}

/** Extract text and review flags from a legacy binary Word (.doc) OLE2 container. */
export function extractDoc(
  container: Ole2Container,
  bytesRead: number,
  limits: ResolvedLimits,
  startMs: number,
): ExtractionResult {
  const warnings = [...container.warnings];
  const wordDoc = container.readStream("WordDocument");
  if (!wordDoc) {
    return buildDocResult({ ok: false, status: "rejected", reviewRequired: true, warnings: [...warnings, "Missing or unreadable WordDocument stream."], text: "", truncated: false, bytesRead, startMs });
  }
  const fib = parseFib(wordDoc);
  if (fib?.encrypted) {
    return buildDocResult({ ok: false, status: "encrypted", reviewRequired: true, warnings: [...warnings, "Word document is encrypted (FIB fEncrypted flag is set)."], text: "", truncated: false, bytesRead, startMs });
  }
  const pieceText = tryExtractDocPieces(container, wordDoc, fib, limits.maxChars);
  if (pieceText !== null) {
    const norm = normalizeAndCapText(pieceText, limits.maxChars);
    if (norm.truncated) warnings.push(`Output truncated at maxChars (${limits.maxChars}).`);
    return buildDocResult({ ok: true, status: "extracted", reviewRequired: norm.truncated, warnings, text: norm.text, truncated: norm.truncated, bytesRead, startMs });
  }

  warnings.push("Word piece table (CLX/PlcPcd) missing or damaged; fell back to bounded printable-text scan.");
  const fallbackRaw = fallbackScanWordDoc(wordDoc, limits.maxChars + 1);
  const norm = normalizeAndCapText(fallbackRaw, limits.maxChars);
  return buildDocResult({ ok: true, status: "partial", reviewRequired: true, warnings, text: norm.text, truncated: norm.truncated, bytesRead, startMs });
}

interface DocResultSpec {
  readonly ok: boolean;
  readonly status: ExtractionResult["status"];
  readonly reviewRequired: boolean;
  readonly warnings: readonly string[];
  readonly text: string;
  readonly truncated: boolean;
  readonly bytesRead: number;
  readonly startMs: number;
}

function buildDocResult(spec: DocResultSpec): ExtractionResult {
  return {
    ok: spec.ok,
    format: "doc",
    status: spec.status,
    reviewRequired: spec.reviewRequired,
    warnings: spec.warnings,
    text: spec.text,
    stats: {
      bytesRead: spec.bytesRead,
      charsExtracted: spec.text.length,
      truncated: spec.truncated,
      durationMs: Math.max(0, performance.now() - spec.startMs),
    },
  };
}
