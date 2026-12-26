/**
 * OpenDocument XML paragraph, heading, and slide text extraction helpers.
 *
 * @packageDocumentation
 */
import type { XmlToken } from "./odfXml.js";
import type { ResolvedLimits, SlideData } from "./types.js";

const ODT_INLINE_MAP: ReadonlyMap<string, string> = new Map<string, string>([
  ["text:tab", "\t"],
  ["text:line-break", "\n"],
]);

function inlineOdtToken(t: XmlToken): string {
  if (t.kind === "text") return t.text;
  if (t.kind !== "self" && t.kind !== "open") return "";
  if (t.name === "text:s") {
    const count = Math.min(Number.parseInt(t.attrs.get("text:c") ?? "1", 10) || 1, 64);
    return " ".repeat(Math.max(1, count));
  }
  return ODT_INLINE_MAP.get(t.name) ?? "";
}

/** Return true when an ODF XML tag name represents a paragraph or heading block. */
export function isParaTag(name: string): boolean {
  return name === "text:p" || name === "text:h";
}

interface OdtAccum {
  readonly paragraphs: string[];
  inPara: boolean;
  cur: string;
  total: number;
}

function stepOdtToken(t: XmlToken, acc: OdtAccum): void {
  if (isParaTag(t.name)) {
    if (t.kind === "open") { acc.inPara = true; acc.cur = ""; }
    else if (t.kind === "close") { acc.paragraphs.push(acc.cur); acc.total += acc.cur.length + 1; acc.inPara = false; }
    return;
  }
  if (acc.inPara) acc.cur += inlineOdtToken(t);
}

/** Extract ordered paragraph text from ODT `content.xml` tokens. */
export function extractOdtText(tokens: readonly XmlToken[], limits: ResolvedLimits): string {
  const acc: OdtAccum = { paragraphs: [], inPara: false, cur: "", total: 0 };
  for (const t of tokens) {
    if (acc.total > limits.maxChars) break;
    stepOdtToken(t, acc);
  }
  return acc.paragraphs.join("\n");
}


interface OdpAccum {
  readonly slides: SlideData[];
  inPage: boolean;
  inPara: boolean;
  curPara: string;
  pageParas: string[];
  total: number;
}

function handleOdpPageBoundary(t: XmlToken, acc: OdpAccum): void {
  if (t.kind === "open") {
    acc.inPage = true;
    acc.pageParas = [];
  } else if (t.kind === "close" && acc.inPage) {
    acc.slides.push({ index: acc.slides.length + 1, text: acc.pageParas.join("\n") });
    acc.inPage = false;
  }
}

function handleOdpParaBoundary(t: XmlToken, acc: OdpAccum): void {
  if (t.kind === "open") {
    acc.inPara = true;
    acc.curPara = "";
    return;
  }
  if (t.kind !== "close") return;
  const trimmed = acc.curPara.trim();
  if (trimmed.length > 0) {
    acc.pageParas.push(trimmed);
    acc.total += trimmed.length + 1;
  }
  acc.inPara = false;
}

function stepOdpToken(t: XmlToken, acc: OdpAccum): void {
  if (t.name === "draw:page") {
    handleOdpPageBoundary(t, acc);
    return;
  }
  if (!acc.inPage) return;
  if (isParaTag(t.name)) handleOdpParaBoundary(t, acc);
  else if (acc.inPara && t.kind === "text") acc.curPara += t.text;
}

/** Extract per-slide text blocks from ODP `content.xml` tokens. */
export function extractOdpSlides(tokens: readonly XmlToken[], limits: ResolvedLimits): SlideData[] {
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

