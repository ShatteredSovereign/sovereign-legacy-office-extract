/**
 * Rich Text Format (.rtf) control-word and group text extractor.
 *
 * @packageDocumentation
 */
import { cp1252ByteToChar, normalizeAndCapText } from "./encoding.js";
import type { ExtractionResult, ResolvedLimits } from "./types.js";

const IGNORED_DESTINATIONS = new Set([
  "fonttbl", "colortbl", "stylesheet", "info", "pict", "object",
  "header", "footer", "headerl", "headerr", "headerf", "footerl",
  "footerr", "footerf", "datafield", "themedata", "colorschememapping",
  "datastore", "latentstyles", "listtable", "listoverridetable",
  "revtbl", "rsidtbl", "mmathPr", "xmlnstbl", "pgdsctbl", "generator",
  "fldinst", "bkmkstart", "bkmkend", "xe", "tc", "rxe",
]);

const SPECIAL_WORDS: ReadonlyMap<string, string> = new Map<string, string>([
  ["par", "\n"],
  ["line", "\n"],
  ["tab", "\t"],
  ["emdash", "\u2014"],
  ["endash", "\u2013"],
  ["lquote", "\u2018"],
  ["rquote", "\u2019"],
  ["ldblquote", "\u201c"],
  ["rdblquote", "\u201d"],
  ["bullet", "\u2022"],
]);

interface RtfGroupState {
  uc: number;
  skip: boolean;
}

interface RtfCursor {
  pos: number;
  readonly len: number;
  readonly text: string;
  readonly stack: RtfGroupState[];
  skipChars: number;
  out: string;
  depthExceeded: boolean;
  outputCapped: boolean;
  unmatchedClose: boolean;
}

/**
 * Returns true if the buffer begins with an RTF header ({\rtf).
 */
const RTF_HEADER = [0x7b, 0x5c, 0x72, 0x74, 0x66] as const;
const ASCII_WS = new Set([0x20, 0x09, 0x0a, 0x0d]);

/** Return true when `buf` begins with the `{\\rtf` header signature. */
export function isRtfBuffer(buf: Uint8Array): boolean {
  let i = 0;
  const limit = Math.min(buf.length, 32);
  while (i < limit && ASCII_WS.has(buf[i] ?? 0)) i++;
  if (i + RTF_HEADER.length > buf.length) return false;
  return RTF_HEADER.every((b, idx) => buf[i + idx] === b);
}

function currentState(c: RtfCursor): RtfGroupState {
  return c.stack[c.stack.length - 1] ?? { uc: 1, skip: false };
}

function emitChar(c: RtfCursor, ch: string, maxChars: number): void {
  const st = currentState(c);
  if (st.skip) return;
  if (c.skipChars > 0) {
    c.skipChars--;
    return;
  }
  if (c.out.length < maxChars) c.out += ch;
  else c.outputCapped = true;
}

const SYMBOL_ESCAPES: ReadonlyMap<string, string> = new Map<string, string>([
  ["\\", "\\"],
  ["{", "{"],
  ["}", "}"],
  ["~", " "],
  ["_", "-"],
  ["\n", "\n"],
  ["\r", "\r"],
]);

function handleHexEscape(c: RtfCursor, maxChars: number): void {
  if (c.pos + 2 > c.len) return;
  const val = Number.parseInt(c.text.slice(c.pos, c.pos + 2), 16);
  if (Number.isNaN(val)) return;
  c.pos += 2;
  emitChar(c, cp1252ByteToChar(val), maxChars);
}

function handleSymbolEscape(c: RtfCursor, sym: string, maxChars: number): void {
  if (sym === "*") {
    currentState(c).skip = true;
    return;
  }
  if (sym === "'") {
    handleHexEscape(c, maxChars);
    return;
  }
  const literal = SYMBOL_ESCAPES.get(sym);
  if (literal !== undefined) emitChar(c, literal, maxChars);
}

function readControlWord(c: RtfCursor): { readonly word: string; readonly param: number | null } {
  const wordStart = c.pos;
  while (c.pos < c.len && isAsciiAlpha(c.text.charCodeAt(c.pos))) c.pos++;
  const word = c.text.slice(wordStart, c.pos);

  let param: number | null = null;
  if (c.pos < c.len && (c.text[c.pos] === "-" || isAsciiDigit(c.text.charCodeAt(c.pos)))) {
    const numStart = c.pos;
    if (c.text[c.pos] === "-") c.pos++;
    while (c.pos < c.len && isAsciiDigit(c.text.charCodeAt(c.pos))) c.pos++;
    const parsed = Number.parseInt(c.text.slice(numStart, c.pos), 10);
    if (Number.isFinite(parsed)) param = parsed;
  }
  if (c.pos < c.len && c.text[c.pos] === " ") c.pos++;
  return { word, param };
}

function emitRtfUnicode(c: RtfCursor, st: RtfGroupState, param: number, maxChars: number): void {
  const code = param < 0 ? param + 65536 : param;
  if (!st.skip) {
    if (c.out.length < maxChars) c.out += String.fromCharCode(code & 0xffff);
    else c.outputCapped = true;
  }
  c.skipChars = st.uc;
}

function applyParamControlWord(c: RtfCursor, word: string, param: number, maxChars: number): boolean {
  const st = currentState(c);
  if (word === "bin" && param > 0) {
    c.pos = Math.min(c.len, c.pos + param);
    return true;
  }
  if (word === "uc" && param >= 0) {
    st.uc = Math.min(param, 16);
    return true;
  }
  if (word === "u") {
    emitRtfUnicode(c, st, param, maxChars);
    return true;
  }
  return false;
}

function applyControlWord(c: RtfCursor, word: string, param: number | null, maxChars: number): void {
  if (IGNORED_DESTINATIONS.has(word)) {
    currentState(c).skip = true;
    return;
  }
  if (param !== null && applyParamControlWord(c, word, param, maxChars)) return;
  const mapped = SPECIAL_WORDS.get(word);
  if (mapped !== undefined) emitChar(c, mapped, maxChars);
}

function isAsciiAlpha(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isAsciiDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

function pushRtfGroup(c: RtfCursor, maxDepth: number): void {
  if (c.stack.length >= maxDepth) {
    c.depthExceeded = true;
    return;
  }
  const parent = currentState(c);
  c.stack.push({ uc: parent.uc, skip: parent.skip });
}

function popRtfGroup(c: RtfCursor): void {
  if (c.stack.length > 0) c.stack.pop();
  else c.unmatchedClose = true;
  c.skipChars = 0;
}

function stepRtfToken(c: RtfCursor, limits: ResolvedLimits): void {
  const ch = c.text[c.pos] ?? "";
  c.pos++;
  if (ch === "{") return pushRtfGroup(c, limits.maxNestingDepth);
  if (ch === "}") return popRtfGroup(c);
  if (ch === "\\") return handleBackslash(c, limits.maxChars);
  if (ch !== "\r" && ch !== "\n") emitChar(c, ch, limits.maxChars);
}

function handleBackslash(c: RtfCursor, maxChars: number): void {
  if (c.pos >= c.len) return;
  const nextCode = c.text.charCodeAt(c.pos);
  if (isAsciiAlpha(nextCode)) {
    const { word, param } = readControlWord(c);
    applyControlWord(c, word, param, maxChars);
  } else {
    const sym = c.text[c.pos] ?? "";
    c.pos++;
    handleSymbolEscape(c, sym, maxChars);
  }
}

/**
 * Extracts text from an RTF buffer with strict brace nesting limits and destination skipping.
 */
export function extractRtf(
  buf: Uint8Array,
  limits: ResolvedLimits,
  startMs: number,
): ExtractionResult {
  const decoder = new TextDecoder("latin1");
  const text = decoder.decode(buf);
  const c: RtfCursor = {
    pos: 0, len: text.length, text, stack: [], skipChars: 0, out: "",
    depthExceeded: false, outputCapped: false, unmatchedClose: false,
  };

  while (c.pos < c.len && !c.depthExceeded) stepRtfToken(c, limits);
  return finishRtfExtract(c, buf.length, limits, startMs);
}

function finishRtfExtract(c: RtfCursor, bytesRead: number, limits: ResolvedLimits, startMs: number): ExtractionResult {
  const durationMs = Math.max(0, performance.now() - startMs);
  if (c.depthExceeded) {
    return {
      ok: false, format: "rtf", status: "rejected", reviewRequired: true,
      warnings: [`RTF group nesting depth exceeded limit (${limits.maxNestingDepth}).`],
      text: "", stats: { bytesRead, charsExtracted: 0, truncated: false, durationMs },
    };
  }
  const norm = normalizeAndCapText(c.out, limits.maxChars);
  const truncated = norm.truncated || c.outputCapped;
  const unbalanced = c.stack.length > 0 || c.unmatchedClose;
  const warnings: string[] = [];
  if (truncated) warnings.push(`Output truncated at maxChars (${limits.maxChars}).`);
  if (unbalanced) warnings.push("RTF group braces are unbalanced.");
  return {
    ok: true, format: "rtf", status: unbalanced ? "partial" : "extracted",
    reviewRequired: truncated || unbalanced, warnings, text: norm.text,
    stats: { bytesRead, charsExtracted: norm.text.length, truncated, durationMs },
  };
}
