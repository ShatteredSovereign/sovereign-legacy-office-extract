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

function walkPptRecords(
  buf: Uint8Array,
  start: number,
  end: number,
  depth: number,
  limits: ResolvedLimits,
  state: PptWalkState,
): void {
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
    if (recType === RT_SLIDE_CONTAINER || recType === RT_NOTES_CONTAINER || recType === RT_SLIDE_PERSIST_ATOM) {
      ensureSlide(state);
    }

    if (recVer === 0x0f) {
      walkPptRecords(buf, payloadStart, payloadEnd, depth + 1, limits, state);
    } else {
      appendPptTextAtom(buf, recType, payloadStart, payloadEnd, state);
    }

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
    return buildPptResult(false, "encrypted", true, [...warnings, "PowerPoint presentation is encrypted (EncryptedSummary stream present)."], "", [], false, bytesRead, startMs);
  }
  const stream = container.readStream("PowerPoint Document");
  if (!stream) {
    return buildPptResult(false, "rejected", true, [...warnings, "Missing or unreadable PowerPoint Document stream."], "", [], false, bytesRead, startMs);
  }

  const state: PptWalkState = {
    slides: [],
    currentSlide: [],
    chars: 0,
    encrypted: false,
    depthExceeded: false,
  };
  walkPptRecords(stream, 0, stream.length, 0, limits, state);
  ensureSlide(state);

  if (state.encrypted) {
    return buildPptResult(false, "encrypted", true, [...warnings, "PowerPoint presentation is encrypted (CryptSession10Container present)."], "", [], false, bytesRead, startMs);
  }
  if (state.depthExceeded) {
    return buildPptResult(false, "rejected", true, [...warnings, `PowerPoint record nesting depth exceeded limit (${limits.maxNestingDepth}).`], "", [], false, bytesRead, startMs);
  }

  const slides: SlideData[] = state.slides.map((chunks, i) => ({
    index: i + 1,
    text: chunks.join("\n"),
  }));
  const flat = slides.map((s) => `[Slide ${s.index}]\n${s.text}`).join("\n\n");
  const norm = normalizeAndCapText(flat, limits.maxChars);
  if (norm.truncated) warnings.push(`Output truncated at maxChars (${limits.maxChars}).`);
  return buildPptResult(true, "extracted", norm.truncated, warnings, norm.text, slides, norm.truncated, bytesRead, startMs);
}

function buildPptResult(
  ok: boolean,
  status: ExtractionResult["status"],
  reviewRequired: boolean,
  warnings: readonly string[],
  text: string,
  slides: readonly SlideData[],
  truncated: boolean,
  bytesRead: number,
  startMs: number,
): ExtractionResult {
  return {
    ok,
    format: "ppt",
    status,
    reviewRequired,
    warnings,
    text,
    slides,
    stats: {
      bytesRead,
      charsExtracted: text.length,
      truncated,
      durationMs: Math.max(0, performance.now() - startMs),
      slideCount: slides.length,
    },
  };
}

function appendPptTextAtom(
  buf: Uint8Array,
  recType: number,
  start: number,
  end: number,
  state: PptWalkState,
): void {
  if (recType !== RT_TEXT_CHARS_ATOM && recType !== RT_TEXT_BYTES_ATOM) return;
  const txt = (recType === RT_TEXT_CHARS_ATOM ? decodeUtf16Le(buf, start, end) : decodeCp1252(buf, start, end)).trim();
  if (txt.length > 0) {
    state.currentSlide.push(txt);
    state.chars += txt.length;
  }
}
