/**
 * Binary Excel 97-2003 (.xls) workbook and worksheet extractor.
 *
 * @packageDocumentation
 */
import { normalizeAndCapText } from "./encoding.js";
import type { Ole2Container } from "./ole2.js";
import type { ExtractionResult, ResolvedLimits, SheetData } from "./types.js";
import {
  decodeFormulaCached,
  decodeLongBiff8String,
  decodeRk,
  decodeShortBiff8String,
  formatNum,
  parseSst,
  readRecords,
  REC_BOF,
  REC_BOOLERR,
  REC_BOUNDSHEET,
  REC_EOF,
  REC_FILEPASS,
  REC_FORMULA,
  REC_LABEL,
  REC_LABELSST,
  REC_MULRK,
  REC_NUMBER,
  REC_RK,
  REC_SST,
  REC_STRING,
  type BiffRecord,
  type BoundSheet,
} from "./xlsBiff.js";

interface SheetAccum {
  readonly grid: Map<number, Map<number, string>>;
  cellCount: number;
  truncated: boolean;
  pendingFormulaCell: { readonly row: number; readonly col: number } | null;
}

function setCell(acc: SheetAccum, pos: { row: number; col: number }, val: string, limits: ResolvedLimits): void {
  const { row, col } = pos;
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

const SIMPLE_CELL_DECODERS: Readonly<Record<number, (rec: BiffRecord, view: DataView, sst: readonly string[]) => string | null>> = {
  [REC_LABELSST]: (rec, view, sst) => (rec.data.length >= 10 ? (sst[view.getUint32(6, true)] ?? "") : null),
  [REC_LABEL]: (rec) => decodeLongBiff8String(rec.data, 6),
  [REC_NUMBER]: (rec, view) => (rec.data.length >= 14 ? formatNum(view.getFloat64(6, true)) : null),
  [REC_RK]: (rec, view) => (rec.data.length >= 10 ? formatNum(decodeRk(view.getUint32(6, true))) : null),
  [REC_BOOLERR]: (rec) => decodeBoolErr(rec.data),
};

function decodeSimpleCellValue(rec: BiffRecord, view: DataView, sst: readonly string[]): string | null {
  const fn = SIMPLE_CELL_DECODERS[rec.opcode];
  return fn ? fn(rec, view, sst) : null;
}

function handleFormulaCell(rec: BiffRecord, pos: { row: number; col: number }, acc: SheetAccum, limits: ResolvedLimits): void { const { row, col } = pos;
  const f = decodeFormulaCached(rec.data);
  if (f.expectsString) acc.pendingFormulaCell = { row, col };
  else if (f.value !== null) setCell(acc, { row: row, col: col }, f.value, limits);
}

function handleCellRecord(
  rec: BiffRecord,
  acc: SheetAccum,
  sst: readonly string[],
  limits: ResolvedLimits,
): void {
  if (rec.opcode === REC_STRING && acc.pendingFormulaCell) {
    setCell(acc, acc.pendingFormulaCell, decodeLongBiff8String(rec.data, 0), limits);
    acc.pendingFormulaCell = null;
    return;
  }
  acc.pendingFormulaCell = null;
  if (rec.data.length < 6) return;
  const view = new DataView(rec.data.buffer, rec.data.byteOffset, rec.data.byteLength);
  const row = view.getUint16(0, true);
  const col = view.getUint16(2, true);
  if (rec.opcode === REC_MULRK) return parseMulRk(rec.data, { row, col }, acc, limits);
  if (rec.opcode === REC_FORMULA) return handleFormulaCell(rec, { row, col }, acc, limits);
  const simple = decodeSimpleCellValue(rec, view, sst);
  if (simple !== null) setCell(acc, { row: row, col: col }, simple, limits);
}

function parseMulRk(data: Uint8Array, pos: { row: number; col: number }, acc: SheetAccum, limits: ResolvedLimits): void {
  const { row, col: firstCol } = pos;
  if (data.length < 10) return;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const count = Math.floor((data.length - 6) / 6);
  for (let i = 0; i < count; i++) {
    const rk = view.getUint32(4 + i * 6 + 2, true);
    setCell(acc, { row: row, col: firstCol + i }, formatNum(decodeRk(rk)), limits);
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

interface WorkbookGlobals {
  readonly encrypted: boolean;
  readonly sst: readonly string[];
  readonly boundSheets: readonly BoundSheet[];
}

function appendBoundSheet(rec: BiffRecord, boundSheets: BoundSheet[]): void {
  if (rec.data.length < 8) return;
  const view = new DataView(rec.data.buffer, rec.data.byteOffset, rec.data.byteLength);
  const name = decodeShortBiff8String(rec.data, 6) || `Sheet${boundSheets.length + 1}`;
  boundSheets.push({ offset: view.getUint32(0, true), name });
}

function parseWorkbookGlobals(records: readonly BiffRecord[], maxStrings: number): WorkbookGlobals {
  let sst: string[] = [];
  const boundSheets: BoundSheet[] = [];
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (!rec || rec.opcode === REC_EOF) break;
    if (rec.opcode === REC_FILEPASS) return { encrypted: true, sst: [], boundSheets: [] };
    sst = applyGlobalRecord(rec, { records, i, maxStrings, boundSheets, sst });
  }
  return { encrypted: false, sst, boundSheets };
}

function applyGlobalRecord(
  rec: BiffRecord,
  ctx: { records: readonly BiffRecord[]; i: number; maxStrings: number; boundSheets: BoundSheet[]; sst: string[] },
): string[] {
  if (rec.opcode === REC_BOUNDSHEET) appendBoundSheet(rec, ctx.boundSheets);
  return rec.opcode === REC_SST ? parseSst(ctx.records, ctx.i, ctx.maxStrings) : ctx.sst;
}

interface XlsResultSpec {
  readonly ok: boolean;
  readonly status: ExtractionResult["status"];
  readonly reviewRequired: boolean;
  readonly warnings: readonly string[];
  readonly text: string;
  readonly sheets: readonly SheetData[];
  readonly truncated: boolean;
  readonly bytesRead: number;
  readonly startMs: number;
}

function buildXlsResult(spec: XlsResultSpec): ExtractionResult {
  return {
    ok: spec.ok,
    format: "xls",
    status: spec.status,
    reviewRequired: spec.reviewRequired,
    warnings: spec.warnings,
    text: spec.text,
    sheets: spec.sheets,
    stats: {
      bytesRead: spec.bytesRead,
      charsExtracted: spec.text.length,
      truncated: spec.truncated,
      durationMs: Math.max(0, performance.now() - spec.startMs),
      sheetCount: spec.sheets.length,
    },
  };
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
    return buildXlsResult({ ok: false, status: "rejected", reviewRequired: true, warnings: [...warnings, "Missing or unreadable Workbook/Book stream."], text: "", sheets: [], truncated: false, bytesRead, startMs });
  }

  const globals = parseWorkbookGlobals(readRecords(stream, 0), limits.maxCellsPerSheet);
  if (globals.encrypted) {
    return buildXlsResult({ ok: false, status: "encrypted", reviewRequired: true, warnings: [...warnings, "Excel workbook is encrypted (BIFF FILEPASS record present)."], text: "", sheets: [], truncated: false, bytesRead, startMs });
  }

  const sheets = globals.boundSheets.map((bs) => parseSheetSubstream(stream, bs, globals.sst, limits));
  const anySheetTrunc = sheets.some((s) => s.truncated);
  if (anySheetTrunc) warnings.push("One or more Excel sheets reached row/cell safety caps.");

  const flat = sheets.map((s) => `# ${s.name}\n` + s.rows.map((r) => r.join("\t")).join("\n")).join("\n\n");
  const norm = normalizeAndCapText(flat, limits.maxChars);
  if (norm.truncated) warnings.push(`Output truncated at maxChars (${limits.maxChars}).`);

  const truncated = norm.truncated || anySheetTrunc;
  return buildXlsResult({ ok: true, status: "extracted", reviewRequired: truncated, warnings, text: norm.text, sheets, truncated, bytesRead, startMs });
}
