import { decodeCp1252, decodeUtf16Le, normalizeAndCapText } from "./encoding.js";
import type { Ole2Container } from "./ole2.js";
import type { ExtractionResult, ResolvedLimits, SheetData } from "./types.js";

const REC_BOF = 0x0809;
const REC_EOF = 0x000a;
const REC_FILEPASS = 0x002f;
const REC_CONTINUE = 0x003c;
const REC_BOUNDSHEET = 0x0085;
const REC_SST = 0x00fc;
const REC_LABELSST = 0x00fd;
const REC_LABEL = 0x0204;
const REC_NUMBER = 0x0203;
const REC_RK = 0x027e;
const REC_MULRK = 0x00bd;
const REC_FORMULA = 0x0006;
const REC_STRING = 0x0207;
const REC_BOOLERR = 0x0205;

interface BiffRecord {
  readonly opcode: number;
  readonly offset: number;
  readonly data: Uint8Array;
}

interface BoundSheet {
  readonly offset: number;
  readonly name: string;
}

function readRecords(stream: Uint8Array, startOffset = 0, maxRecords = 500_000): BiffRecord[] {
  const records: BiffRecord[] = [];
  const view = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  let pos = startOffset;
  while (pos + 4 <= stream.length && records.length < maxRecords) {
    const opcode = view.getUint16(pos, true);
    const len = view.getUint16(pos + 2, true);
    if (pos + 4 + len > stream.length) break;
    records.push({ opcode, offset: pos, data: stream.subarray(pos + 4, pos + 4 + len) });
    pos += 4 + len;
  }
  return records;
}

function decodeShortBiff8String(data: Uint8Array, offset: number): string {
  if (offset + 2 > data.length) return "";
  const cch = data[offset] ?? 0;
  const flags = data[offset + 1] ?? 0;
  const isUtf16 = (flags & 0x01) !== 0;
  const strStart = offset + 2;
  if (isUtf16) return decodeUtf16Le(data, strStart, strStart + cch * 2);
  return decodeCp1252(data, strStart, strStart + cch);
}

function decodeLongBiff8String(data: Uint8Array, offset: number): string {
  if (offset + 3 > data.length) return "";
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const cch = view.getUint16(offset, true);
  const flags = data[offset + 2] ?? 0;
  let pos = offset + 3;
  if ((flags & 0x08) !== 0) pos += 2;
  if ((flags & 0x04) !== 0) pos += 4;
  const isUtf16 = (flags & 0x01) !== 0;
  if (isUtf16) return decodeUtf16Le(data, pos, pos + cch * 2);
  return decodeCp1252(data, pos, pos + cch);
}

class SstCursor {
  private recIdx = 0;
  private pos = 0;
  private readonly chunks: readonly Uint8Array[];

  constructor(chunks: readonly Uint8Array[]) {
    this.chunks = chunks;
  }

  hasMore(): boolean {
    return this.recIdx < this.chunks.length;
  }

  readByte(): number | null {
    while (this.recIdx < this.chunks.length) {
      const chunk = this.chunks[this.recIdx];
      if (!chunk || this.pos >= chunk.length) {
        this.recIdx++;
        this.pos = 0;
        continue;
      }
      const b = chunk[this.pos] ?? 0;
      this.pos++;
      return b;
    }
    return null;
  }

  readUint16(): number | null {
    const b0 = this.readByte();
    const b1 = this.readByte();
    if (b0 === null || b1 === null) return null;
    return b0 | (b1 << 8);
  }

  readUint32(): number | null {
    const w0 = this.readUint16();
    const w1 = this.readUint16();
    if (w0 === null || w1 === null) return null;
    return (w0 | (w1 << 16)) >>> 0;
  }

  skip(n: number): void {
    let rem = n;
    while (rem > 0 && this.recIdx < this.chunks.length) {
      const chunk = this.chunks[this.recIdx];
      if (!chunk) break;
      const avail = chunk.length - this.pos;
      if (avail <= 0) {
        this.recIdx++;
        this.pos = 0;
      } else if (avail >= rem) {
        this.pos += rem;
        rem = 0;
      } else {
        rem -= avail;
        this.recIdx++;
        this.pos = 0;
      }
    }
  }

  readStringChars(cch: number, initialUtf16: boolean): string {
    let isUtf16 = initialUtf16;
    let remaining = cch;
    let out = "";
    while (remaining > 0 && this.recIdx < this.chunks.length) {
      const chunk = this.chunks[this.recIdx];
      if (!chunk || this.pos >= chunk.length) {
        this.recIdx++;
        this.pos = 0;
        const contFlag = this.readByte();
        if (contFlag === null) break;
        isUtf16 = (contFlag & 0x01) !== 0;
        continue;
      }
      const bytesPerChar = isUtf16 ? 2 : 1;
      const availChars = Math.floor((chunk.length - this.pos) / bytesPerChar);
      const take = Math.min(remaining, availChars);
      if (take <= 0) {
        this.recIdx++;
        this.pos = 0;
        continue;
      }
      const end = this.pos + take * bytesPerChar;
      out += isUtf16 ? decodeUtf16Le(chunk, this.pos, end) : decodeCp1252(chunk, this.pos, end);
      this.pos = end;
      remaining -= take;
    }
    return out;
  }
}

function readNextSstEntry(cursor: SstCursor): string | null {
  const cch = cursor.readUint16();
  const flags = cursor.readByte();
  if (cch === null || flags === null) return null;
  const richRuns = (flags & 0x08) !== 0 ? (cursor.readUint16() ?? 0) : 0;
  const extBytes = (flags & 0x04) !== 0 ? (cursor.readUint32() ?? 0) : 0;
  const str = cursor.readStringChars(cch, (flags & 0x01) !== 0);
  if (richRuns > 0) cursor.skip(richRuns * 4);
  if (extBytes > 0) cursor.skip(extBytes);
  return str;
}

function parseSst(records: readonly BiffRecord[], sstIndex: number, maxStrings: number): string[] {
  const sstRec = records[sstIndex];
  if (!sstRec || sstRec.data.length < 8) return [];
  const chunks: Uint8Array[] = [sstRec.data];
  for (let i = sstIndex + 1; i < records.length; i++) {
    const next = records[i];
    if (!next || next.opcode !== REC_CONTINUE) break;
    chunks.push(next.data);
  }
  const cursor = new SstCursor(chunks);
  cursor.skip(4);
  const uniqueCount = Math.min(cursor.readUint32() ?? 0, maxStrings);
  const out: string[] = [];
  for (let i = 0; i < uniqueCount && cursor.hasMore(); i++) {
    const entry = readNextSstEntry(cursor);
    if (entry === null) break;
    out.push(entry);
  }
  return out;
}

function decodeRk(rk: number): number {
  const div100 = (rk & 0x01) !== 0;
  const isInt = (rk & 0x02) !== 0;
  let val: number;
  if (isInt) {
    val = rk >> 2;
  } else {
    const buf = new ArrayBuffer(8);
    const view = new DataView(buf);
    view.setUint32(4, rk & 0xfffffffc, true);
    view.setUint32(0, 0, true);
    val = view.getFloat64(0, true);
  }
  return div100 ? val / 100 : val;
}

function formatNum(n: number): string {
  if (!Number.isFinite(n)) return "";
  return String(n);
}

function decodeFormulaCached(data: Uint8Array): { readonly value: string | null; readonly expectsString: boolean } {
  if (data.length < 14) return { value: null, expectsString: false };
  const b6 = data[12] ?? 0;
  const b7 = data[13] ?? 0;
  if (b6 === 0xff && b7 === 0xff) {
    const kind = data[6] ?? 0;
    if (kind === 0) return { value: null, expectsString: true };
    if (kind === 1) return { value: (data[8] ?? 0) !== 0 ? "TRUE" : "FALSE", expectsString: false };
    if (kind === 2) return { value: "#ERR", expectsString: false };
    return { value: "", expectsString: false };
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return { value: formatNum(view.getFloat64(6, true)), expectsString: false };
}

interface SheetAccum {
  readonly grid: Map<number, Map<number, string>>;
  cellCount: number;
  truncated: boolean;
  pendingFormulaCell: { readonly row: number; readonly col: number } | null;
}

function setCell(acc: SheetAccum, row: number, col: number, val: string, limits: ResolvedLimits): void {
  if (row >= limits.maxRowsPerSheet || acc.cellCount >= limits.maxCellsPerSheet) {
    acc.truncated = true;
    return;
  }
  let rowMap = acc.grid.get(row);
  if (!rowMap) {
    rowMap = new Map<number, string>();
    acc.grid.set(row, rowMap);
  }
  if (!rowMap.has(col)) acc.cellCount++;
  rowMap.set(col, val);
}

function decodeBoolErr(data: Uint8Array): string | null {
  if (data.length < 8) return null;
  if ((data[7] ?? 0) !== 0) return "#ERR";
  return (data[6] ?? 0) !== 0 ? "TRUE" : "FALSE";
}

function decodeSimpleCellValue(rec: BiffRecord, view: DataView, sst: readonly string[]): string | null {
  switch (rec.opcode) {
    case REC_LABELSST:
      return rec.data.length >= 10 ? (sst[view.getUint32(6, true)] ?? "") : null;
    case REC_LABEL:
      return decodeLongBiff8String(rec.data, 6);
    case REC_NUMBER:
      return rec.data.length >= 14 ? formatNum(view.getFloat64(6, true)) : null;
    case REC_RK:
      return rec.data.length >= 10 ? formatNum(decodeRk(view.getUint32(6, true))) : null;
    case REC_BOOLERR:
      return decodeBoolErr(rec.data);
    default:
      return null;
  }
}

function handleCellRecord(
  rec: BiffRecord,
  acc: SheetAccum,
  sst: readonly string[],
  limits: ResolvedLimits,
): void {
  if (rec.opcode === REC_STRING && acc.pendingFormulaCell) {
    setCell(acc, acc.pendingFormulaCell.row, acc.pendingFormulaCell.col, decodeLongBiff8String(rec.data, 0), limits);
    acc.pendingFormulaCell = null;
    return;
  }
  acc.pendingFormulaCell = null;
  if (rec.data.length < 6) return;
  const view = new DataView(rec.data.buffer, rec.data.byteOffset, rec.data.byteLength);
  const row = view.getUint16(0, true);
  const col = view.getUint16(2, true);
  if (rec.opcode === REC_MULRK) {
    parseMulRk(rec.data, row, col, acc, limits);
    return;
  }
  if (rec.opcode === REC_FORMULA) {
    const f = decodeFormulaCached(rec.data);
    if (f.expectsString) acc.pendingFormulaCell = { row, col };
    else if (f.value !== null) setCell(acc, row, col, f.value, limits);
    return;
  }
  const simple = decodeSimpleCellValue(rec, view, sst);
  if (simple !== null) setCell(acc, row, col, simple, limits);
}

function parseMulRk(
  data: Uint8Array,
  row: number,
  firstCol: number,
  acc: SheetAccum,
  limits: ResolvedLimits,
): void {
  if (data.length < 10) return;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const count = Math.floor((data.length - 6) / 6);
  for (let i = 0; i < count; i++) {
    const rk = view.getUint32(4 + i * 6 + 2, true);
    setCell(acc, row, firstCol + i, formatNum(decodeRk(rk)), limits);
  }
}

function materializeSheet(name: string, acc: SheetAccum): SheetData {
  const sortedRows = [...acc.grid.keys()].sort((a, b) => a - b);
  const rows: string[][] = [];
  for (const r of sortedRows) {
    const rowMap = acc.grid.get(r);
    if (!rowMap) continue;
    const maxCol = Math.max(...rowMap.keys(), 0);
    const cells: string[] = [];
    for (let c = 0; c <= maxCol; c++) cells.push(rowMap.get(c) ?? "");
    rows.push(cells);
  }
  return { name, rows, truncated: acc.truncated };
}

function parseSheetSubstream(
  stream: Uint8Array,
  sheet: BoundSheet,
  sst: readonly string[],
  limits: ResolvedLimits,
): SheetData {
  const acc: SheetAccum = { grid: new Map(), cellCount: 0, truncated: false, pendingFormulaCell: null };
  const recs = readRecords(stream, sheet.offset);
  let started = false;
  for (const rec of recs) {
    if (rec.opcode === REC_BOF) {
      if (started) break;
      started = true;
      continue;
    }
    if (rec.opcode === REC_EOF) break;
    handleCellRecord(rec, acc, sst, limits);
  }
  return materializeSheet(sheet.name, acc);
}

/**
 * Extracts sheets and text from a legacy Excel 97-2003 BIFF8 (.xls) OLE2 container.
 */
export function extractXls(
  container: Ole2Container,
  bytesRead: number,
  limits: ResolvedLimits,
  startMs: number,
): ExtractionResult {
  const warnings = [...container.warnings];
  const stream = container.readStream("Workbook") ?? container.readStream("Book");
  if (!stream) {
    return buildXlsResult(false, "rejected", true, [...warnings, "Missing or unreadable Workbook/Book stream."], "", [], false, bytesRead, startMs);
  }

  const globals = readRecords(stream, 0);
  const boundSheets: BoundSheet[] = [];
  let sst: string[] = [];
  for (let i = 0; i < globals.length; i++) {
    const rec = globals[i];
    if (!rec) break;
    if (rec.opcode === REC_FILEPASS) {
      return buildXlsResult(false, "encrypted", true, [...warnings, "Excel workbook is encrypted (BIFF FILEPASS record present)."], "", [], false, bytesRead, startMs);
    }
    if (rec.opcode === REC_BOUNDSHEET && rec.data.length >= 8) {
      const view = new DataView(rec.data.buffer, rec.data.byteOffset, rec.data.byteLength);
      boundSheets.push({ offset: view.getUint32(0, true), name: decodeShortBiff8String(rec.data, 6) || `Sheet${boundSheets.length + 1}` });
    } else if (rec.opcode === REC_SST) {
      sst = parseSst(globals, i, limits.maxCellsPerSheet);
    } else if (rec.opcode === REC_EOF) {
      break;
    }
  }

  const sheets = boundSheets.map((bs) => parseSheetSubstream(stream, bs, sst, limits));
  const anySheetTrunc = sheets.some((s) => s.truncated);
  if (anySheetTrunc) warnings.push("One or more Excel sheets reached row/cell safety caps.");

  const flat = sheets
    .map((s) => `# ${s.name}\n` + s.rows.map((r) => r.join("\t")).join("\n"))
    .join("\n\n");
  const norm = normalizeAndCapText(flat, limits.maxChars);
  if (norm.truncated) warnings.push(`Output truncated at maxChars (${limits.maxChars}).`);
  const truncated = norm.truncated || anySheetTrunc;
  return buildXlsResult(true, "extracted", truncated, warnings, norm.text, sheets, truncated, bytesRead, startMs);
}

function buildXlsResult(
  ok: boolean,
  status: ExtractionResult["status"],
  reviewRequired: boolean,
  warnings: readonly string[],
  text: string,
  sheets: readonly SheetData[],
  truncated: boolean,
  bytesRead: number,
  startMs: number,
): ExtractionResult {
  return {
    ok,
    format: "xls",
    status,
    reviewRequired,
    warnings,
    text,
    sheets,
    stats: {
      bytesRead,
      charsExtracted: text.length,
      truncated,
      durationMs: Math.max(0, performance.now() - startMs),
      sheetCount: sheets.length,
    },
  };
}
