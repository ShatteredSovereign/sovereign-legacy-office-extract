/**
 * Bounded, zip-bomb-safe ZIP central-directory reader and entry inflater.
 *
 * @packageDocumentation
 */
import { inflateRawSync } from "node:zlib";
import type { ResolvedLimits } from "./types.js";

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

/** Metadata for one central-directory entry in a ZIP archive. */
export interface ZipEntryMeta {
  readonly name: string;
  readonly compressionMethod: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
  readonly encrypted: boolean;
}

/** Parsed ZIP archive handle exposing bounded entry decompression. */
export interface ZipArchive {
  readonly entries: readonly ZipEntryMeta[];
  hasEntry(name: string): boolean;
  readEntry(name: string): { readonly ok: true; readonly data: Uint8Array } | { readonly ok: false; readonly reason: string };
}

export type ZipOpenOutcome =
  | { readonly ok: true; readonly archive: ZipArchive }
  | { readonly ok: false; readonly reason: string };

/**
 * Returns true if the buffer starts with a ZIP local file header signature.
 */
export function isZipBuffer(buf: Uint8Array): boolean {
  return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05) && (buf[3] === 0x04 || buf[3] === 0x06);
}

/**
 * Checks whether a ZIP entry path attempts path traversal or absolute addressing.
 */
export function isUnsafeZipPath(entryName: string): boolean {
  if (entryName.includes("\u0000")) return true;
  if (entryName.startsWith("/") || entryName.startsWith("\\")) return true;
  if (/^[A-Za-z]:/.test(entryName)) return true;
  const parts = entryName.replace(/\\/g, "/").split("/");
  return parts.some((p) => p === "..");
}

function findEocdOffset(buf: Uint8Array): number {
  const minOffset = Math.max(0, buf.length - 65_557);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === EOCD_SIG) return i;
  }
  return -1;
}

function parseCentralDirectory(req: {
  readonly buf: Uint8Array;
  readonly cdOffset: number;
  readonly cdSize: number;
  readonly expectedEntries: number;
  readonly limits: ResolvedLimits;
}): { readonly entries: ZipEntryMeta[]; readonly error?: string } {
  const { buf, cdOffset, cdSize, expectedEntries, limits } = req;
  if (expectedEntries > limits.maxEntries) {
    return { entries: [], error: `ZIP entry count (${expectedEntries}) exceeds limit (${limits.maxEntries}).` };
  }
  if (cdOffset + cdSize > buf.length) {
    return { entries: [], error: "ZIP central directory out of bounds." };
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const entries: ZipEntryMeta[] = [];
  let pos = cdOffset;
  const cdEnd = cdOffset + cdSize;
  let totalDeclaredUncompressed = 0;

  const CD_HEADER_BYTES = 46;
  const MIN_RATIO_CHECK_BYTES = 1024;
  while (pos + CD_HEADER_BYTES <= cdEnd && entries.length <= limits.maxEntries) {
    if (view.getUint32(pos, true) !== CD_SIG) {
      return { entries: [], error: "Corrupted ZIP central directory signature." };
    }
    const flags = view.getUint16(pos + 8, true);
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const uncompSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const lfhOffset = view.getUint32(pos + 42, true);
    if (pos + CD_HEADER_BYTES + nameLen > cdEnd) {
      return { entries: [], error: "Truncated ZIP central directory entry." };
    }
    const name = decoder.decode(buf.subarray(pos + 46, pos + 46 + nameLen));
    if (isUnsafeZipPath(name)) {
      return { entries: [], error: `Rejected unsafe ZIP path traversal entry: ${name}` };
    }
    totalDeclaredUncompressed += uncompSize;
    if (totalDeclaredUncompressed > limits.maxUncompressedBytes) {
      return { entries: [], error: `ZIP declared uncompressed size exceeds limit (${limits.maxUncompressedBytes} bytes).` };
    }
    if (uncompSize > MIN_RATIO_CHECK_BYTES && uncompSize / Math.max(compSize, 1) > limits.maxCompressionRatio) {
      return { entries: [], error: `ZIP entry "${name}" exceeds compression ratio limit (${limits.maxCompressionRatio}x).` };
    }
    entries.push({
      name,
      compressionMethod: method,
      compressedSize: compSize,
      uncompressedSize: uncompSize,
      localHeaderOffset: lfhOffset,
      encrypted: (flags & 0x01) !== 0,
    });
    pos += CD_HEADER_BYTES + nameLen + extraLen + commentLen;
  }
  if (entries.length > limits.maxEntries) {
    return { entries: [], error: `ZIP entry count exceeds limit (${limits.maxEntries}).` };
  }
  return { entries };
}

function inflateEntry(
  buf: Uint8Array,
  meta: ZipEntryMeta,
  limits: ResolvedLimits,
  remainingBudget: number,
): { readonly ok: true; readonly data: Uint8Array } | { readonly ok: false; readonly reason: string } {
  if (meta.encrypted) return { ok: false, reason: `ZIP entry "${meta.name}" is encrypted.` };
  const LOCAL_HEADER_BYTES = 30;
  if (meta.localHeaderOffset + LOCAL_HEADER_BYTES > buf.length) return { ok: false, reason: "ZIP local file header out of bounds." };
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (view.getUint32(meta.localHeaderOffset, true) !== LFH_SIG) {
    return { ok: false, reason: "Invalid ZIP local file header signature." };
  }
  const nameLen = view.getUint16(meta.localHeaderOffset + 26, true);
  const extraLen = view.getUint16(meta.localHeaderOffset + 28, true);
  const dataStart = meta.localHeaderOffset + 30 + nameLen + extraLen;
  const dataEnd = dataStart + meta.compressedSize;
  if (dataEnd > buf.length) return { ok: false, reason: "ZIP entry payload out of bounds." };

  const slice = buf.subarray(dataStart, dataEnd);
  if (meta.compressionMethod === 0) {
    if (slice.length > remainingBudget) {
      return { ok: false, reason: `ZIP entry "${meta.name}" exceeds uncompressed size limit.` };
    }
    return { ok: true, data: slice };
  }
  if (meta.compressionMethod !== 8) {
    return { ok: false, reason: `Unsupported ZIP compression method ${meta.compressionMethod} for "${meta.name}".` };
  }
  try {
    const out = inflateRawSync(slice, { maxOutputLength: remainingBudget });
    const MIN_INFLATE_RATIO_BYTES = 1024;
    if (out.length > MIN_INFLATE_RATIO_BYTES && out.length / Math.max(slice.length, 1) > limits.maxCompressionRatio) {
      return { ok: false, reason: `ZIP entry "${meta.name}" actual decompression ratio exceeds limit (${limits.maxCompressionRatio}x).` };
    }
    return { ok: true, data: out };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `ZIP decompression rejected for "${meta.name}": ${msg}` };
  }
}

/**
 * Opens a ZIP buffer with strict entry count, path-traversal, size, and ratio guards.
 */
export function openZip(buf: Uint8Array, limits: ResolvedLimits): ZipOpenOutcome {
  const EOCD_MIN_BYTES = 22;
  if (buf.length < EOCD_MIN_BYTES) return { ok: false, reason: "ZIP buffer too small." };
  const eocdOff = findEocdOffset(buf);
  if (eocdOff < 0) return { ok: false, reason: "ZIP End of Central Directory not found." };

  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const totalEntries = view.getUint16(eocdOff + 10, true);
  const cdSize = view.getUint32(eocdOff + 12, true);
  const cdOffset = view.getUint32(eocdOff + 16, true);

  const parsed = parseCentralDirectory({ buf, cdOffset, cdSize, expectedEntries: totalEntries, limits });
  if (parsed.error) return { ok: false, reason: parsed.error };

  const byName = new Map<string, ZipEntryMeta>();
  for (const e of parsed.entries) byName.set(e.name, e);

  let budgetUsed = 0;
  const archive: ZipArchive = {
    entries: parsed.entries,
    hasEntry(name: string): boolean {
      return byName.has(name);
    },
    readEntry(name: string) {
      const meta = byName.get(name);
      if (!meta) return { ok: false, reason: `ZIP entry "${name}" not found.` };
      const remaining = Math.max(0, limits.maxUncompressedBytes - budgetUsed);
      const res = inflateEntry(buf, meta, limits, remaining);
      if (res.ok) budgetUsed += res.data.length;
      return res;
    },
  };
  return { ok: true, archive };
}
