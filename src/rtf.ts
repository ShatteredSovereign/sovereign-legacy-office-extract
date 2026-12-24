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

const SPECIAL_WORDS: Record<string, string> = {
  par: "\n",
  line: "\n",
  tab: "\t",
  emdash: "\u2014",
  endash: "\u2013",
  lquote: "\u2018",
  rquote: "\u2019",
  ldblquote: "\u201c",
  rdblquote: "\u201d",
  bullet: "\u2022",
};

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
}

/**
 * Returns true if the buffer begins with an RTF header ({\rtf).
 */
export function isRtfBuffer(buf: Uint8Array): boolean {
  let i = 0;
  while (i < buf.length && i < 32 && (buf[i] === 0x20 || buf[i] === 0x09 || buf[i] === 0x0a || buf[i] === 0x0d)) {
    i++;
  }
  if (i + 5 > buf.length) return false;
  return (
    buf[i] === 0x7b &&
    buf[i + 1] === 0x5c &&
    buf[i + 2] === 0x72 &&
    buf[i + 3] === 0x74 &&
    buf[i + 4] === 0x66
  );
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
  if (c.out.length <= maxChars) {
    c.out += ch;
  }
}

function handleSymbolEscape(c: RtfCursor, sym: string, maxChars: number): void {
  if (sym === "*") {
    currentState(c).skip = true;
    return;
  }
  if (sym === "'" && c.pos + 2 <= c.len) {
    const hex = c.text.slice(c.pos, c.pos + 2);
    const val = Number.parseInt(hex, 16);
    if (!Number.isNaN(val)) {
      c.pos += 2;
      emitChar(c, cp1252ByteToChar(val), maxChars);
    }
    return;
  }
  if (sym === "\\" || sym === "{" || sym === "}") emitChar(c, sym, maxChars);
  else if (sym === "~") emitChar(c, " ", maxChars);
  else if (sym === "_") emitChar(c, "-", maxChars);
  else if (sym === "\n" || sym === "\r") emitChar(c, "\n", maxChars);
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

function applyControlWord(c: RtfCursor, word: string, param: number | null, maxChars: number): void {
  const st = currentState(c);
  if (word === "bin" && param !== null && param > 0) {
    c.pos = Math.min(c.len, c.pos + param);
    return;
  }
  if (IGNORED_DESTINATIONS.has(word)) {
    st.skip = true;
    return;
  }
  if (word === "uc" && param !== null && param >= 0) {
    st.uc = Math.min(param, 16);
    return;
  }
  if (word === "u" && param !== null) {
    const code = param < 0 ? param + 65536 : param;
    if (!st.skip && c.out.length <= maxChars) {
      c.out += String.fromCharCode(code & 0xffff);
    }
    c.skipChars = st.uc;
    return;
  }
  const mapped = SPECIAL_WORDS[word];
  if (mapped !== undefined) {
    emitChar(c, mapped, maxChars);
  }
}

function isAsciiAlpha(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isAsciiDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

function stepRtfToken(c: RtfCursor, limits: ResolvedLimits): void {
  const ch = c.text[c.pos] ?? "";
  c.pos++;
  if (ch === "{") {
    if (c.stack.length >= limits.maxNestingDepth) {
      c.depthExceeded = true;
      return;
    }
    const parent = currentState(c);
    c.stack.push({ uc: parent.uc, skip: parent.skip });
  } else if (ch === "}") {
    if (c.stack.length > 0) c.stack.pop();
    c.skipChars = 0;
  } else if (ch === "\\") {
    handleBackslash(c, limits.maxChars);
  } else if (ch !== "\r" && ch !== "\n") {
    emitChar(c, ch, limits.maxChars);
  }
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
    pos: 0,
    len: text.length,
    text,
    stack: [],
    skipChars: 0,
    out: "",
    depthExceeded: false,
  };

  while (c.pos < c.len && !c.depthExceeded) {
    stepRtfToken(c, limits);
  }

  if (c.depthExceeded) {
    return {
      ok: false,
      format: "rtf",
      status: "rejected",
      reviewRequired: true,
      warnings: [`RTF group nesting depth exceeded limit (${limits.maxNestingDepth}).`],
      text: "",
      stats: {
        bytesRead: buf.length,
        charsExtracted: 0,
        truncated: false,
        durationMs: Math.max(0, performance.now() - startMs),
      },
    };
  }

  const norm = normalizeAndCapText(c.out, limits.maxChars);
  const warnings: string[] = [];
  if (norm.truncated) warnings.push(`Output truncated at maxChars (${limits.maxChars}).`);
  return {
    ok: true,
    format: "rtf",
    status: "extracted",
    reviewRequired: norm.truncated,
    warnings,
    text: norm.text,
    stats: {
      bytesRead: buf.length,
      charsExtracted: norm.text.length,
      truncated: norm.truncated,
      durationMs: Math.max(0, performance.now() - startMs),
    },
  };
}
