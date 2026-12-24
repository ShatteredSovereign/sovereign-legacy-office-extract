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

function parseFib(wordDoc: Uint8Array): FibInfo | null {
  if (wordDoc.length < 0x1aa) return null;
  const view = new DataView(wordDoc.buffer, wordDoc.byteOffset, wordDoc.byteLength);
  const wIdent = view.getUint16(0, true);
  if (wIdent !== 0xa5ec && wIdent !== 0xa5dc) return null;

  const flags = view.getUint16(10, true);
  const encrypted = (flags & 0x0100) !== 0;
  const tableStreamName = (flags & 0x0200) !== 0 ? "1Table" : "0Table";

  const csw = view.getUint16(32, true);
  const lwStart = 34 + csw * 2;
  if (lwStart + 2 > wordDoc.length) return { encrypted, tableStreamName, ccpText: 0, fcClx: 0, lcbClx: 0 };
  const cslw = view.getUint16(lwStart, true);
  const fibRgLwStart = lwStart + 2;
  const ccpText = fibRgLwStart + 16 <= wordDoc.length ? view.getUint32(fibRgLwStart + 12, true) : 0;

  const fcLcbCountOff = fibRgLwStart + cslw * 4;
  if (fcLcbCountOff + 2 > wordDoc.length) {
    return { encrypted, tableStreamName, ccpText, fcClx: 0, lcbClx: 0 };
  }
  const cbRgFcLcb = view.getUint16(fcLcbCountOff, true);
  const clxOff = fcLcbCountOff + 2 + 33 * 8;
  if (cbRgFcLcb <= 33 || clxOff + 8 > wordDoc.length) {
    return { encrypted, tableStreamName, ccpText, fcClx: 0, lcbClx: 0 };
  }
  return {
    encrypted,
    tableStreamName,
    ccpText,
    fcClx: view.getUint32(clxOff, true),
    lcbClx: view.getUint32(clxOff + 4, true),
  };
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

function extractPiecesFromClx(
  wordDoc: Uint8Array,
  tableStream: Uint8Array,
  fib: FibInfo,
  maxChars: number,
): string | null {
  if (fib.lcbClx < 5 || fib.fcClx + fib.lcbClx > tableStream.length) return null;
  const view = new DataView(tableStream.buffer, tableStream.byteOffset, tableStream.byteLength);
  let pos = fib.fcClx;
  const end = fib.fcClx + fib.lcbClx;
  for (let guard = 0; guard < 1024 && pos < end; guard++) {
    const clxt = tableStream[pos] ?? 0;
    if (clxt === 0x01) {
      if (pos + 3 > end) return null;
      const cbGrpprl = view.getUint16(pos + 1, true);
      pos += 3 + cbGrpprl;
    } else if (clxt === 0x02) {
      if (pos + 5 > end) return null;
      const lcbPcdt = view.getUint32(pos + 1, true);
      const plcStart = pos + 5;
      if (lcbPcdt < 16 || (lcbPcdt - 4) % 12 !== 0 || plcStart + lcbPcdt > end) return null;
      return decodePlcPcd(wordDoc, tableStream, plcStart, lcbPcdt, fib.ccpText, maxChars);
    } else {
      return null;
    }
  }
  return null;
}

function decodePlcPcd(
  wordDoc: Uint8Array,
  tableStream: Uint8Array,
  plcStart: number,
  lcbPcdt: number,
  ccpText: number,
  maxChars: number,
): string | null {
  const view = new DataView(tableStream.buffer, tableStream.byteOffset, tableStream.byteLength);
  const pieceCount = (lcbPcdt - 4) / 12;
  const pcdBase = plcStart + (pieceCount + 1) * 4;
  const chunks: string[] = [];
  let totalChars = 0;
  const limit = ccpText > 0 ? Math.min(ccpText, maxChars + 1) : maxChars + 1;

  for (let i = 0; i < pieceCount && totalChars < limit; i++) {
    const cpStart = view.getUint32(plcStart + i * 4, true);
    const cpEnd = view.getUint32(plcStart + (i + 1) * 4, true);
    if (cpEnd <= cpStart) continue;
    const fcRaw = view.getUint32(pcdBase + i * 8 + 2, true);
    const isCompressed = (fcRaw & 0x40000000) !== 0;
    const charCount = Math.min(cpEnd - cpStart, limit - totalChars);
    if (isCompressed) {
      const byteOff = (fcRaw & 0x3fffffff) >>> 1;
      if (byteOff >= wordDoc.length) return null;
      chunks.push(decodeCp1252(wordDoc, byteOff, Math.min(wordDoc.length, byteOff + charCount)));
    } else {
      const byteOff = fcRaw & 0x3fffffff;
      if (byteOff >= wordDoc.length) return null;
      chunks.push(decodeUtf16Le(wordDoc, byteOff, Math.min(wordDoc.length, byteOff + charCount * 2)));
    }
    totalChars += charCount;
  }
  return cleanWordChars(chunks.join(""));
}

function fallbackScanWordDoc(wordDoc: Uint8Array, maxChars: number): string {
  const scanStart = Math.min(512, wordDoc.length);
  const runs: string[] = [];
  let cur = "";
  let total = 0;
  for (let i = scanStart; i < wordDoc.length && total < maxChars; i++) {
    const b = wordDoc[i] ?? 0;
    if ((b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d) {
      cur += String.fromCharCode(b);
    } else {
      if (cur.trim().length >= 4) {
        runs.push(cur.trim());
        total += cur.length;
      }
      cur = "";
    }
  }
  if (cur.trim().length >= 4 && total < maxChars) runs.push(cur.trim());
  return runs.join("\n");
}

/**
 * Extracts text from a legacy Word 97-2003 (.doc) OLE2 container.
 */
export function extractDoc(
  container: Ole2Container,
  bytesRead: number,
  limits: ResolvedLimits,
  startMs: number,
): ExtractionResult {
  const warnings = [...container.warnings];
  const wordDoc = container.readStream("WordDocument");
  if (!wordDoc) {
    return buildDocResult(false, "rejected", true, [...warnings, "Missing or unreadable WordDocument stream."], "", false, bytesRead, startMs);
  }
  const fib = parseFib(wordDoc);
  if (fib?.encrypted) {
    return buildDocResult(false, "encrypted", true, [...warnings, "Word document is encrypted (FIB fEncrypted flag is set)."], "", false, bytesRead, startMs);
  }
  const tableStream = fib ? container.readStream(fib.tableStreamName) : null;
  if (fib && tableStream) {
    const pieceText = extractPiecesFromClx(wordDoc, tableStream, fib, limits.maxChars);
    if (pieceText !== null) {
      const norm = normalizeAndCapText(pieceText, limits.maxChars);
      if (norm.truncated) warnings.push(`Output truncated at maxChars (${limits.maxChars}).`);
      return buildDocResult(true, "extracted", norm.truncated, warnings, norm.text, norm.truncated, bytesRead, startMs);
    }
  }

  warnings.push("Word piece table (CLX/PlcPcd) missing or damaged; fell back to bounded printable-text scan.");
  const fallbackRaw = fallbackScanWordDoc(wordDoc, limits.maxChars + 1);
  const norm = normalizeAndCapText(fallbackRaw, limits.maxChars);
  return buildDocResult(true, "partial", true, warnings, norm.text, norm.truncated, bytesRead, startMs);
}

function buildDocResult(
  ok: boolean,
  status: ExtractionResult["status"],
  reviewRequired: boolean,
  warnings: readonly string[],
  text: string,
  truncated: boolean,
  bytesRead: number,
  startMs: number,
): ExtractionResult {
  return {
    ok,
    format: "doc",
    status,
    reviewRequired,
    warnings,
    text,
    stats: {
      bytesRead,
      charsExtracted: text.length,
      truncated,
      durationMs: Math.max(0, performance.now() - startMs),
    },
  };
}
