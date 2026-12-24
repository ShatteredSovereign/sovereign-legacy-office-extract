import { normalizeAndCapText } from "./encoding.js";
import type { ExtractionResult, LegacyFormat, ResolvedLimits, SheetData, SlideData } from "./types.js";
import type { ZipArchive } from "./zip.js";

const ODF_MIME_MAP: Record<string, LegacyFormat> = {
  "application/vnd.oasis.opendocument.text": "odt",
  "application/vnd.oasis.opendocument.spreadsheet": "ods",
  "application/vnd.oasis.opendocument.presentation": "odp",
};

interface XmlToken {
  readonly kind: "open" | "close" | "self" | "text";
  readonly name: string;
  readonly attrs: ReadonlyMap<string, string>;
  readonly text: string;
}

/**
 * Rejects XML containing DOCTYPE or ENTITY declarations (XXE / entity-expansion bombs).
 */
export function detectHostileXmlProlog(xml: string): string | null {
  if (/<!\s*DOCTYPE\b/i.test(xml)) return "Rejected XML containing <!DOCTYPE> declaration (XXE/entity guard).";
  if (/<!\s*ENTITY\b/i.test(xml)) return "Rejected XML containing <!ENTITY> declaration (entity-expansion guard).";
  return null;
}

function decodeXmlEntities(raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_m, ent: string) => {
    if (ent === "amp") return "&";
    if (ent === "lt") return "<";
    if (ent === "gt") return ">";
    if (ent === "quot") return '"';
    if (ent === "apos") return "'";
    const code = ent.startsWith("#x")
      ? Number.parseInt(ent.slice(2), 16)
      : Number.parseInt(ent.slice(1), 10);
    if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return "";
    return String.fromCodePoint(code);
  });
}

function parseAttributes(raw: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null = re.exec(raw);
  while (m !== null) {
    const key = m[1];
    if (key) attrs.set(key, decodeXmlEntities(m[2] ?? m[3] ?? ""));
    m = re.exec(raw);
  }
  return attrs;
}

function skipSpecialXml(xml: string, lt: number, tokens: XmlToken[]): number | null {
  if (xml.startsWith("<!--", lt)) {
    const end = xml.indexOf("-->", lt + 4);
    return end < 0 ? xml.length : end + 3;
  }
  if (xml.startsWith("<![CDATA[", lt)) {
    const end = xml.indexOf("]]>", lt + 9);
    const body = end < 0 ? xml.slice(lt + 9) : xml.slice(lt + 9, end);
    tokens.push({ kind: "text", name: "", attrs: new Map(), text: body });
    return end < 0 ? xml.length : end + 3;
  }
  if (xml.startsWith("<?", lt)) {
    const end = xml.indexOf("?>", lt + 2);
    return end < 0 ? xml.length : end + 2;
  }
  return null;
}

function parseTagToken(tagBody: string): XmlToken {
  if (tagBody.startsWith("/")) {
    return { kind: "close", name: tagBody.slice(1).trim(), attrs: new Map(), text: "" };
  }
  const isSelf = tagBody.endsWith("/");
  const cleanBody = isSelf ? tagBody.slice(0, -1).trim() : tagBody;
  const spaceIdx = cleanBody.search(/\s/);
  const name = spaceIdx < 0 ? cleanBody : cleanBody.slice(0, spaceIdx);
  const attrRaw = spaceIdx < 0 ? "" : cleanBody.slice(spaceIdx + 1);
  return { kind: isSelf ? "self" : "open", name, attrs: parseAttributes(attrRaw), text: "" };
}

function tokenizeXml(
  xml: string,
  maxDepth: number,
): { readonly tokens: XmlToken[]; readonly error?: string } {
  const tokens: XmlToken[] = [];
  let pos = 0;
  let depth = 0;

  while (pos < xml.length) {
    const lt = xml.indexOf("<", pos);
    if (lt < 0) {
      tokens.push({ kind: "text", name: "", attrs: new Map(), text: decodeXmlEntities(xml.slice(pos)) });
      break;
    }
    if (lt > pos) {
      tokens.push({ kind: "text", name: "", attrs: new Map(), text: decodeXmlEntities(xml.slice(pos, lt)) });
    }
    const skipped = skipSpecialXml(xml, lt, tokens);
    if (skipped !== null) {
      pos = skipped;
      continue;
    }
    const gt = xml.indexOf(">", lt + 1);
    if (gt < 0) break;
    const tagBody = xml.slice(lt + 1, gt).trim();
    pos = gt + 1;
    if (tagBody.length === 0 || tagBody.startsWith("!")) continue;
    const tok = parseTagToken(tagBody);
    if (tok.kind === "close") depth = Math.max(0, depth - 1);
    else if (tok.kind === "open" && ++depth > maxDepth) {
      return { tokens: [], error: `XML nesting depth exceeded limit (${maxDepth}).` };
    }
    tokens.push(tok);
  }
  return { tokens };
}

function inlineOdtToken(t: XmlToken): string {
  if (t.kind === "text") return t.text;
  if (t.kind !== "self" && t.kind !== "open") return "";
  if (t.name === "text:tab") return "\t";
  if (t.name === "text:line-break") return "\n";
  if (t.name === "text:s") {
    const count = Math.min(Number.parseInt(t.attrs.get("text:c") ?? "1", 10) || 1, 64);
    return " ".repeat(Math.max(1, count));
  }
  return "";
}

function isParaTag(name: string): boolean {
  return name === "text:p" || name === "text:h";
}

function extractOdtText(tokens: readonly XmlToken[], limits: ResolvedLimits): string {
  const paragraphs: string[] = [];
  let inPara = false;
  let cur = "";
  let total = 0;

  for (const t of tokens) {
    if (total > limits.maxChars) break;
    if (t.kind === "open" && isParaTag(t.name)) {
      inPara = true;
      cur = "";
    } else if (t.kind === "close" && isParaTag(t.name)) {
      paragraphs.push(cur);
      total += cur.length + 1;
      inPara = false;
    } else if (inPara) {
      cur += inlineOdtToken(t);
    }
  }
  return paragraphs.join("\n");
}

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
  if (rep > 1_000_000) {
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

function stepOdsCellToken(t: XmlToken, st: OdsState, limits: ResolvedLimits): void {
  if (st.inRow && isOdsCellTag(t.name)) {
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

interface OdpAccum {
  readonly slides: SlideData[];
  inPage: boolean;
  inPara: boolean;
  curPara: string;
  pageParas: string[];
  total: number;
}

function stepOdpToken(t: XmlToken, acc: OdpAccum): void {
  if (t.name === "draw:page") {
    if (t.kind === "open") {
      acc.inPage = true;
      acc.pageParas = [];
    } else if (t.kind === "close" && acc.inPage) {
      acc.slides.push({ index: acc.slides.length + 1, text: acc.pageParas.join("\n") });
      acc.inPage = false;
    }
    return;
  }
  if (!acc.inPage) return;
  if (isParaTag(t.name)) {
    if (t.kind === "open") {
      acc.inPara = true;
      acc.curPara = "";
    } else if (t.kind === "close") {
      const trimmed = acc.curPara.trim();
      if (trimmed.length > 0) {
        acc.pageParas.push(trimmed);
        acc.total += trimmed.length + 1;
      }
      acc.inPara = false;
    }
  } else if (acc.inPara && t.kind === "text") {
    acc.curPara += t.text;
  }
}

function extractOdpSlides(tokens: readonly XmlToken[], limits: ResolvedLimits): SlideData[] {
  const acc: OdpAccum = { slides: [], inPage: false, inPara: false, curPara: "", pageParas: [], total: 0 };
  for (const t of tokens) {
    if (acc.total > limits.maxChars) break;
    stepOdpToken(t, acc);
  }
  return acc.slides;
}

/**
 * Detects whether a ZIP archive is an OpenDocument file (.odt, .ods, .odp).
 */
export function detectOdfFormat(archive: ZipArchive): LegacyFormat | null {
  if (archive.hasEntry("mimetype")) {
    const mimeRes = archive.readEntry("mimetype");
    if (mimeRes.ok) {
      const mime = new TextDecoder("utf-8").decode(mimeRes.data).trim();
      const mapped = ODF_MIME_MAP[mime];
      if (mapped) return mapped;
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

function buildOdsResult(tokens: readonly XmlToken[], bytesRead: number, entryCount: number, limits: ResolvedLimits, startMs: number): ExtractionResult {
  const ods = extractOdsSheets(tokens, limits);
  if (ods.rejectedBomb) {
    return odfError("ods", "rejected", ods.warnings[0] ?? "ODS repeated-cell bomb rejected.", bytesRead, entryCount, startMs);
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

function buildOdpResult(tokens: readonly XmlToken[], bytesRead: number, entryCount: number, limits: ResolvedLimits, startMs: number): ExtractionResult {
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
export function extractOdf(
  archive: ZipArchive,
  format: LegacyFormat,
  bytesRead: number,
  limits: ResolvedLimits,
  startMs: number,
): ExtractionResult {
  const entryCount = archive.entries.length;
  if (isEncryptedManifest(archive)) {
    return odfError(format, "encrypted", "OpenDocument archive is encrypted (manifest:encryption-data present).", bytesRead, entryCount, startMs);
  }
  const contentRes = archive.readEntry("content.xml");
  if (!contentRes.ok) return odfError(format, "rejected", contentRes.reason, bytesRead, entryCount, startMs);

  const xml = new TextDecoder("utf-8", { fatal: false }).decode(contentRes.data);
  const hostile = detectHostileXmlProlog(xml);
  if (hostile) return odfError(format, "rejected", hostile, bytesRead, entryCount, startMs);

  const tok = tokenizeXml(xml, limits.maxNestingDepth);
  if (tok.error) return odfError(format, "rejected", tok.error, bytesRead, entryCount, startMs);

  if (format === "ods") return buildOdsResult(tok.tokens, bytesRead, entryCount, limits, startMs);
  if (format === "odp") return buildOdpResult(tok.tokens, bytesRead, entryCount, limits, startMs);

  const norm = normalizeAndCapText(extractOdtText(tok.tokens, limits), limits.maxChars);
  const warnings = norm.truncated ? [`Output truncated at maxChars (${limits.maxChars}).`] : [];
  return {
    ok: true, format, status: "extracted", reviewRequired: norm.truncated, warnings, text: norm.text,
    stats: { bytesRead, charsExtracted: norm.text.length, truncated: norm.truncated, durationMs: Math.max(0, performance.now() - startMs), entriesInspected: entryCount },
  };
}

function odfError(
  format: LegacyFormat,
  status: ExtractionResult["status"],
  warning: string,
  bytesRead: number,
  entriesInspected: number,
  startMs: number,
): ExtractionResult {
  return {
    ok: false, format, status, reviewRequired: true, warnings: [warning], text: "",
    stats: { bytesRead, charsExtracted: 0, truncated: false, durationMs: Math.max(0, performance.now() - startMs), entriesInspected },
  };
}
