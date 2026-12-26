/**
 * OpenDocument (.odt, .ods, .odp) archive validation and extraction.
 *
 * @packageDocumentation
 */
import { extractOdpSlides, extractOdtText } from "./odfText.js";
import { normalizeAndCapText } from "./encoding.js";
import { detectHostileXmlProlog, tokenizeXml, type XmlToken } from "./odfXml.js";
import type { ExtractionResult, LegacyFormat, ResolvedLimits, SheetData } from "./types.js";
import type { ZipArchive } from "./zip.js";

export { detectHostileXmlProlog };

const ODF_MIME_MAP: ReadonlyMap<string, LegacyFormat> = new Map<string, LegacyFormat>([
  ["application/vnd.oasis.opendocument.text", "odt"],
  ["application/vnd.oasis.opendocument.spreadsheet", "ods"],
  ["application/vnd.oasis.opendocument.presentation", "odp"],
]);


interface OdsState {
  readonly sheets: SheetData[];
  readonly warnings: string[];
  rejectedBomb: boolean;
  sheetName: string;
  rows: string[][];
  row: string[];
  rowRepeat: number;
  cellText: string;
  cellRepeat: number;
  inTable: boolean;
  inRow: boolean;
  inCell: boolean;
  cellCount: number;
  truncated: boolean;
}

function clampRepeat(rep: number, attrName: string, st: OdsState, limits: ResolvedLimits): number {
  const MAX_ODF_REPEAT_COUNT = 1_000_000;
  if (rep > MAX_ODF_REPEAT_COUNT) {
    st.rejectedBomb = true;
    st.warnings.push(`Rejected ODS billion-cell bomb (${attrName}=${rep}).`);
    return 0;
  }
  if (rep > limits.maxRepeatedCells) {
    st.truncated = true;
    st.warnings.push(`Clamped ${attrName} (${rep}) to ${limits.maxRepeatedCells}.`);
    return limits.maxRepeatedCells;
  }
  return Math.max(1, rep);
}

function closeOdsRow(st: OdsState, limits: ResolvedLimits): void {
  if (st.row.some((c) => c.length > 0)) {
    for (let r = 0; r < st.rowRepeat; r++) {
      if (st.rows.length >= limits.maxRowsPerSheet || st.cellCount >= limits.maxCellsPerSheet) {
        st.truncated = true;
        break;
      }
      st.rows.push([...st.row]);
      st.cellCount += st.row.length;
    }
  }
  st.inRow = false;
}

function pushOdsCells(st: OdsState, value: string, repeatRaw: number, limits: ResolvedLimits): void {
  const safeRep = clampRepeat(repeatRaw, "table:number-columns-repeated", st, limits);
  if (st.rejectedBomb) return;
  if (value.length === 0 && st.row.length === 0) return;
  for (let k = 0; k < safeRep; k++) {
    if (st.cellCount + st.row.length >= limits.maxCellsPerSheet) {
      st.truncated = true;
      break;
    }
    st.row.push(value);
  }
}

function isOdsCellTag(name: string): boolean {
  return name === "table:table-cell" || name === "table:covered-table-cell";
}

function parseRepeatAttr(t: XmlToken, attr: string): number {
  return Number.parseInt(t.attrs.get(attr) ?? "1", 10) || 1;
}

function handleTableBoundary(t: XmlToken, st: OdsState): boolean {
  if (t.name !== "table:table") return false;
  if (t.kind === "open") {
    st.inTable = true;
    st.sheetName = t.attrs.get("table:name") ?? `Sheet${st.sheets.length + 1}`;
    st.rows = [];
    st.cellCount = 0;
    st.truncated = false;
  } else if (t.kind === "close" && st.inTable) {
    st.sheets.push({ name: st.sheetName, rows: st.rows, truncated: st.truncated });
    st.inTable = false;
  }
  return true;
}

function stepOdsToken(t: XmlToken, st: OdsState, limits: ResolvedLimits): void {
  if (handleTableBoundary(t, st)) return;
  if (t.name === "table:table-row") {
    if (st.inTable && t.kind === "open") {
      st.inRow = true;
      st.row = [];
      st.rowRepeat = clampRepeat(parseRepeatAttr(t, "table:number-rows-repeated"), "table:number-rows-repeated", st, limits);
    } else if (st.inRow && t.kind === "close") {
      closeOdsRow(st, limits);
    }
    return;
  }
  stepOdsCellToken(t, st, limits);
}

function handleOdsCellBoundary(t: XmlToken, st: OdsState, limits: ResolvedLimits): void {
  if (t.kind === "self") {
    pushOdsCells(st, "", parseRepeatAttr(t, "table:number-columns-repeated"), limits);
  } else if (t.kind === "open") {
    st.inCell = true;
    st.cellText = "";
    st.cellRepeat = parseRepeatAttr(t, "table:number-columns-repeated");
  } else if (t.kind === "close" && st.inCell) {
    pushOdsCells(st, st.cellText.trim(), st.cellRepeat, limits);
    st.inCell = false;
  }
}

function stepOdsCellToken(t: XmlToken, st: OdsState, limits: ResolvedLimits): void {
  if (st.inRow && isOdsCellTag(t.name)) {
    handleOdsCellBoundary(t, st, limits);
    return;
  }
  if (!st.inCell) return;
  if (t.kind === "text") st.cellText += t.text;
  else if (t.kind === "close" && t.name === "text:p" && st.cellText.length > 0) st.cellText += " ";
}

function extractOdsSheets(tokens: readonly XmlToken[], limits: ResolvedLimits): OdsState {
  const st: OdsState = {
    sheets: [], warnings: [], rejectedBomb: false, sheetName: "", rows: [], row: [],
    rowRepeat: 1, cellText: "", cellRepeat: 1, inTable: false, inRow: false,
    inCell: false, cellCount: 0, truncated: false,
  };
  for (const t of tokens) {
    if (st.rejectedBomb) break;
    stepOdsToken(t, st, limits);
  }
  return st;
}

/** Identify whether a ZIP archive is an ODT, ODS, or ODP OpenDocument file. */
export function detectOdfFormat(archive: ZipArchive): LegacyFormat | null {
  if (archive.hasEntry("mimetype")) {
    const mimeRes = archive.readEntry("mimetype");
    if (mimeRes.ok) {
      const mime = new TextDecoder("utf-8").decode(mimeRes.data).trim();
      const mapped = ODF_MIME_MAP.get(mime);
      if (mapped !== undefined) return mapped;
    }
  }
  if (archive.hasEntry("content.xml") && archive.hasEntry("META-INF/manifest.xml")) return "odt";
  return null;
}

function isEncryptedManifest(archive: ZipArchive): boolean {
  if (!archive.hasEntry("META-INF/manifest.xml")) return false;
  const manifest = archive.readEntry("META-INF/manifest.xml");
  if (!manifest.ok) return false;
  return new TextDecoder("utf-8", { fatal: false }).decode(manifest.data).includes("encryption-data");
}

interface OdfBuildCtx {
  readonly tokens: readonly XmlToken[];
  readonly bytesRead: number;
  readonly entryCount: number;
  readonly limits: ResolvedLimits;
  readonly startMs: number;
}

function buildOdsResult(ctx: OdfBuildCtx): ExtractionResult {
  const { tokens, bytesRead, entryCount, limits, startMs } = ctx;
  const ods = extractOdsSheets(tokens, limits);
  if (ods.rejectedBomb) {
    return odfError({ format: "ods", status: "rejected", warning: ods.warnings[0] ?? "ODS repeated-cell bomb rejected.", bytesRead, entriesInspected: entryCount, startMs });
  }
  const flat = ods.sheets.map((s) => `# ${s.name}\n` + s.rows.map((r) => r.join("\t")).join("\n")).join("\n\n");
  const norm = normalizeAndCapText(flat, limits.maxChars);
  const warnings = [...ods.warnings];
  if (norm.truncated) warnings.push(`Output truncated at maxChars (${limits.maxChars}).`);
  const anyTrunc = norm.truncated || ods.sheets.some((s) => s.truncated);
  return {
    ok: true, format: "ods", status: "extracted", reviewRequired: anyTrunc || warnings.length > 0,
    warnings, text: norm.text, sheets: ods.sheets,
    stats: { bytesRead, charsExtracted: norm.text.length, truncated: anyTrunc, durationMs: Math.max(0, performance.now() - startMs), entriesInspected: entryCount, sheetCount: ods.sheets.length },
  };
}

function buildOdpResult(ctx: OdfBuildCtx): ExtractionResult {
  const { tokens, bytesRead, entryCount, limits, startMs } = ctx;
  const slides = extractOdpSlides(tokens, limits);
  const flat = slides.map((s) => `[Slide ${s.index}]\n${s.text}`).join("\n\n");
  const norm = normalizeAndCapText(flat, limits.maxChars);
  const warnings = norm.truncated ? [`Output truncated at maxChars (${limits.maxChars}).`] : [];
  return {
    ok: true, format: "odp", status: "extracted", reviewRequired: norm.truncated, warnings, text: norm.text, slides,
    stats: { bytesRead, charsExtracted: norm.text.length, truncated: norm.truncated, durationMs: Math.max(0, performance.now() - startMs), entriesInspected: entryCount, slideCount: slides.length },
  };
}

/**
 * Extracts text (and sheets/slides) from a validated OpenDocument ZIP archive.
 */
export interface ExtractOdfRequest {
  readonly archive: ZipArchive;
  readonly format: LegacyFormat;
  readonly bytesRead: number;
  readonly limits: ResolvedLimits;
  readonly startMs: number;
}

/** Extract text, sheets, or slides from an OpenDocument (.odt/.ods/.odp) buffer. */
export function extractOdf(req: ExtractOdfRequest): ExtractionResult {
  const { archive, format, bytesRead, limits, startMs } = req;
  const entryCount = archive.entries.length;
  const fail = (status: ExtractionResult["status"], warning: string): ExtractionResult =>
    odfError({ format, status, warning, bytesRead, entriesInspected: entryCount, startMs });
  if (isEncryptedManifest(archive)) {
    return fail("encrypted", "OpenDocument archive is encrypted (manifest:encryption-data present).");
  }
  const contentRes = archive.readEntry("content.xml");
  if (!contentRes.ok) return fail("rejected", contentRes.reason);

  const xml = new TextDecoder("utf-8", { fatal: false }).decode(contentRes.data);
  const hostile = detectHostileXmlProlog(xml);
  if (hostile) return fail("rejected", hostile);

  const tok = tokenizeXml(xml, limits.maxNestingDepth);
  if (tok.error) return fail("rejected", tok.error);

  if (format === "ods") return buildOdsResult({ tokens: tok.tokens, bytesRead, entryCount, limits, startMs });
  if (format === "odp") return buildOdpResult({ tokens: tok.tokens, bytesRead, entryCount, limits, startMs });

  const norm = normalizeAndCapText(extractOdtText(tok.tokens, limits), limits.maxChars);
  const warnings = norm.truncated ? [`Output truncated at maxChars (${limits.maxChars}).`] : [];
  return {
    ok: true, format, status: "extracted", reviewRequired: norm.truncated, warnings, text: norm.text,
    stats: { bytesRead, charsExtracted: norm.text.length, truncated: norm.truncated, durationMs: Math.max(0, performance.now() - startMs), entriesInspected: entryCount },
  };
}

function odfError(spec: {
  readonly format: LegacyFormat;
  readonly status: ExtractionResult["status"];
  readonly warning: string;
  readonly bytesRead: number;
  readonly entriesInspected: number;
  readonly startMs: number;
}): ExtractionResult {
  return {
    ok: false, format: spec.format, status: spec.status, reviewRequired: true, warnings: [spec.warning], text: "",
    stats: { bytesRead: spec.bytesRead, charsExtracted: 0, truncated: false, durationMs: Math.max(0, performance.now() - spec.startMs), entriesInspected: spec.entriesInspected },
  };
}

