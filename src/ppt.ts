/**
 * Binary PowerPoint 97-2003 (.ppt) record-stream slide text extractor.
 *
 * @packageDocumentation
 */
import { decodeCp1252, decodeUtf16Le, normalizeAndCapText } from "./encoding.js";
import type { Ole2Container } from "./ole2.js";
import type { ExtractionResult, ResolvedLimits, SlideData } from "./types.js";

const RT_SLIDE_CONTAINER = 0x03ee;
const RT_NOTES_CONTAINER = 0x03f0;
const RT_SLIDE_PERSIST_ATOM = 0x03f3;
const RT_TEXT_CHARS_ATOM = 0x0fa0;
const RT_TEXT_BYTES_ATOM = 0x0fa8;
const RT_CRYPT_SESSION_10 = 0x2f14;

interface PptWalkState {
  readonly slides: string[][];
  currentSlide: string[];
  chars: number;
  encrypted: boolean;
  depthExceeded: boolean;
}

function ensureSlide(state: PptWalkState): void {
  if (state.currentSlide.length > 0) {
    state.slides.push(state.currentSlide);
    state.currentSlide = [];
  }
}

interface PptWalkArgs {
  readonly buf: Uint8Array;
  readonly start: number;
  readonly end: number;
  readonly depth: number;
  readonly limits: ResolvedLimits;
  readonly state: PptWalkState;
}

const SLIDE_BOUNDARY_RECORDS = new Set([RT_SLIDE_CONTAINER, RT_NOTES_CONTAINER, RT_SLIDE_PERSIST_ATOM]);

function dispatchPptRecord(r: {
  readonly buf: Uint8Array;
  readonly recVer: number;
  readonly recType: number;
  readonly payloadStart: number;
  readonly payloadEnd: number;
  readonly depth: number;
  readonly limits: ResolvedLimits;
  readonly state: PptWalkState;
}): void {
  if (SLIDE_BOUNDARY_RECORDS.has(r.recType)) ensureSlide(r.state);
  if (r.recVer === 0x0f) {
    walkPptRecords({ buf: r.buf, start: r.payloadStart, end: r.payloadEnd, depth: r.depth + 1, limits: r.limits, state: r.state });
  } else {
    appendPptTextAtom({ buf: r.buf, recType: r.recType, start: r.payloadStart, end: r.payloadEnd, state: r.state });
  }
}

function walkPptRecords(args: PptWalkArgs): void {
  const { buf, start, end, depth, limits, state } = args;
  if (depth > limits.maxNestingDepth) {
    state.depthExceeded = true;
    return;
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let pos = start;
  while (pos + 8 <= end && !state.encrypted && !state.depthExceeded && state.chars <= limits.maxChars) {
    const verAndInst = view.getUint16(pos, true);
    const recVer = verAndInst & 0x000f;
    const recType = view.getUint16(pos + 2, true);
    const recLen = view.getUint32(pos + 4, true);
    const payloadStart = pos + 8;
    const payloadEnd = Math.min(end, payloadStart + recLen);

    if (recType === RT_CRYPT_SESSION_10) {
      state.encrypted = true;
      return;
    }
    dispatchPptRecord({ buf, recVer, recType, payloadStart, payloadEnd, depth, limits, state });

    if (payloadStart + recLen <= pos) break;
    pos = payloadStart + recLen;
  }
}

/**
 * Extracts slide text from a legacy PowerPoint 97-2003 (.ppt) OLE2 container.
 */
export function extractPpt(
  container: Ole2Container,
  bytesRead: number,
  limits: ResolvedLimits,
  startMs: number,
): ExtractionResult {
  const warnings = [...container.warnings];
  if (container.hasStream("EncryptedSummary")) {
    return buildPptResult({ ok: false, status: "encrypted", reviewRequired: true, warnings: [...warnings, "PowerPoint presentation is encrypted (EncryptedSummary stream present)."], text: "", slides: [], truncated: false, bytesRead, startMs });
  }
  const stream = container.readStream("PowerPoint Document");
  if (!stream) {
    return buildPptResult({ ok: false, status: "rejected", reviewRequired: true, warnings: [...warnings, "Missing or unreadable PowerPoint Document stream."], text: "", slides: [], truncated: false, bytesRead, startMs });
  }

  const state: PptWalkState = {
    slides: [],
    currentSlide: [],
    chars: 0,
    encrypted: false,
    depthExceeded: false,
  };
  walkPptRecords({ buf: stream, start: 0, end: stream.length, depth: 0, limits, state });
  ensureSlide(state);

  if (state.encrypted) {
    return buildPptResult({ ok: false, status: "encrypted", reviewRequired: true, warnings: [...warnings, "PowerPoint presentation is encrypted (CryptSession10Container present)."], text: "", slides: [], truncated: false, bytesRead, startMs });
  }
  if (state.depthExceeded) {
    return buildPptResult({ ok: false, status: "rejected", reviewRequired: true, warnings: [...warnings, `PowerPoint record nesting depth exceeded limit (${limits.maxNestingDepth}).`], text: "", slides: [], truncated: false, bytesRead, startMs });
  }

  const slides: SlideData[] = state.slides.map((chunks, i) => ({
    index: i + 1,
    text: chunks.join("\n"),
  }));
  const flat = slides.map((s) => `[Slide ${s.index}]\n${s.text}`).join("\n\n");
  const norm = normalizeAndCapText(flat, limits.maxChars);
  if (norm.truncated) warnings.push(`Output truncated at maxChars (${limits.maxChars}).`);
  return buildPptResult({ ok: true, status: "extracted", reviewRequired: norm.truncated, warnings, text: norm.text, slides, truncated: norm.truncated, bytesRead, startMs });
}

interface PptResultSpec {
  readonly ok: boolean;
  readonly status: ExtractionResult["status"];
  readonly reviewRequired: boolean;
  readonly warnings: readonly string[];
  readonly text: string;
  readonly slides: readonly SlideData[];
  readonly truncated: boolean;
  readonly bytesRead: number;
  readonly startMs: number;
}

function buildPptResult(spec: PptResultSpec): ExtractionResult {
  return {
    ok: spec.ok,
    format: "ppt",
    status: spec.status,
    reviewRequired: spec.reviewRequired,
    warnings: spec.warnings,
    text: spec.text,
    slides: spec.slides,
    stats: {
      bytesRead: spec.bytesRead,
      charsExtracted: spec.text.length,
      truncated: spec.truncated,
      durationMs: Math.max(0, performance.now() - spec.startMs),
      slideCount: spec.slides.length,
    },
  };
}

function appendPptTextAtom(args: {
  readonly buf: Uint8Array;
  readonly recType: number;
  readonly start: number;
  readonly end: number;
  readonly state: PptWalkState;
}): void {
  if (args.recType !== RT_TEXT_CHARS_ATOM && args.recType !== RT_TEXT_BYTES_ATOM) return;
  const raw = args.recType === RT_TEXT_CHARS_ATOM
    ? decodeUtf16Le(args.buf, args.start, args.end)
    : decodeCp1252(args.buf, args.start, args.end);
  const txt = raw.trim();
  if (txt.length > 0) {
    args.state.currentSlide.push(txt);
    args.state.chars += txt.length;
  }
}
