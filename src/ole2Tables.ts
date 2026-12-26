/**
 * OLE2 header, FAT/DIFAT/MiniFAT allocation tables, and directory entry parsers.
 *
 * @packageDocumentation
 */
import { decodeUtf16Le } from "./encoding.js";
import type { ResolvedLimits } from "./types.js";

const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const;
const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;
const FATSECT = 0xfffffffd;
const DIFSECT = 0xfffffffc;
export const MAXREGSECT = 0xfffffffa;

/** One parsed 128-byte OLE2 directory entry describing a storage or stream. */
export interface Ole2DirectoryEntry {
  readonly name: string;
  readonly objectType: number;
  readonly startSector: number;
  readonly size: number;
}

/** Parsed OLE2 compound document tables ready for stream extraction. */
export interface Ole2Container {
  readonly sectorSize: number;
  readonly miniSectorSize: number;
  readonly miniStreamCutoff: number;
  readonly entries: readonly Ole2DirectoryEntry[];
  readonly warnings: readonly string[];
  hasStream(name: string): boolean;
  readStream(name: string): Uint8Array | null;
}

export type Ole2ParseOutcome =
  | { readonly ok: true; readonly container: Ole2Container }
  | { readonly ok: false; readonly reason: string; readonly rejected: boolean };

/**
 * Returns true if the buffer starts with the 8-byte OLE2 CFBF signature.
 */
export function isOle2Buffer(buf: Uint8Array): boolean {
  if (buf.length < 8) return false;
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== OLE2_MAGIC[i]) return false;
  }
  return true;
}

/** Decoded 512-byte OLE2 compound-file header fields. */
export interface ParsedHeader {
  readonly majorVersion: number;
  readonly sectorSize: number;
  readonly miniSectorSize: number;
  readonly numFatSectors: number;
  readonly firstDirSector: number;
  readonly miniStreamCutoff: number;
  readonly firstMiniFatSector: number;
  readonly numMiniFatSectors: number;
  readonly firstDifatSector: number;
  readonly numDifatSectors: number;
}

const OLE2_HEADER_BYTES = 512;
const HDR_NUM_FAT_SECTORS_OFF = 44;
const HDR_FIRST_DIR_SECTOR_OFF = 48;
const HDR_MINI_CUTOFF_OFF = 56;
const DEFAULT_MINI_CUTOFF_BYTES = 4096;
const HDR_FIRST_MINIFAT_OFF = 60;
const HDR_NUM_MINIFAT_OFF = 64;
const HDR_FIRST_DIFAT_OFF = 68;
const HDR_NUM_DIFAT_OFF = 72;
const HEADER_DIFAT_ENTRIES = 109;

/** Parse and validate the 512-byte OLE2 compound-file header. */
export function parseHeader(buf: Uint8Array): ParsedHeader | string {
  if (buf.length < OLE2_HEADER_BYTES) return "OLE2 header truncated (fewer than 512 bytes).";
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const byteOrder = view.getUint16(28, true);
  if (byteOrder !== 0xfffe) return `Invalid OLE2 byte order marker: 0x${byteOrder.toString(16)}.`;

  const majorVersion = view.getUint16(26, true);
  const sectorShift = view.getUint16(30, true);
  const miniSectorShift = view.getUint16(32, true);
  if (sectorShift !== 9 && sectorShift !== 12) {
    return `Unsupported OLE2 sector shift: ${sectorShift}.`;
  }
  if (miniSectorShift < 4 || miniSectorShift > sectorShift) {
    return `Invalid OLE2 mini-sector shift: ${miniSectorShift}.`;
  }

  return {
    majorVersion,
    sectorSize: 1 << sectorShift,
    miniSectorSize: 1 << miniSectorShift,
    numFatSectors: view.getUint32(HDR_NUM_FAT_SECTORS_OFF, true),
    firstDirSector: view.getUint32(HDR_FIRST_DIR_SECTOR_OFF, true),
    miniStreamCutoff: view.getUint32(HDR_MINI_CUTOFF_OFF, true) || DEFAULT_MINI_CUTOFF_BYTES,
    firstMiniFatSector: view.getUint32(HDR_FIRST_MINIFAT_OFF, true),
    numMiniFatSectors: view.getUint32(HDR_NUM_MINIFAT_OFF, true),
    firstDifatSector: view.getUint32(HDR_FIRST_DIFAT_OFF, true),
    numDifatSectors: view.getUint32(HDR_NUM_DIFAT_OFF, true),
  };
}

function sectorOffset(sectorId: number, sectorSize: number): number {
  return (sectorId + 1) * sectorSize;
}

/** Collect FAT sector IDs from the header DIFAT array and any chained DIFAT sectors. */
export function collectFatSectorIds(
  buf: Uint8Array,
  header: ParsedHeader,
  limits: ResolvedLimits,
): { readonly ids: number[]; readonly error?: string } {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const ids: number[] = [];
  for (let i = 0; i < HEADER_DIFAT_ENTRIES; i++) {
    const sid = view.getUint32(76 + i * 4, true);
    if (sid <= MAXREGSECT) ids.push(sid);
  }
  let difatSect = header.firstDifatSector;
  const visited = new Set<number>();
  const entriesPerDifat = (header.sectorSize >>> 2) - 1;
  for (let step = 0; step < header.numDifatSectors && difatSect <= MAXREGSECT; step++) {
    if (visited.has(difatSect)) return { ids, error: "Cycle detected in OLE2 DIFAT chain." };
    visited.add(difatSect);
    if (ids.length > limits.maxOleSectors) return { ids, error: "OLE2 DIFAT exceeds sector limit." };
    const off = sectorOffset(difatSect, header.sectorSize);
    if (off + header.sectorSize > buf.length) return { ids, error: "OLE2 DIFAT sector out of bounds." };
    for (let j = 0; j < entriesPerDifat; j++) {
      const sid = view.getUint32(off + j * 4, true);
      if (sid <= MAXREGSECT) ids.push(sid);
    }
    difatSect = view.getUint32(off + entriesPerDifat * 4, true);
  }
  return { ids };
}

/** Assemble the flat File Allocation Table (FAT) from its sector IDs. */
export function buildFatTable(
  buf: Uint8Array,
  fatIds: readonly number[],
  sectorSize: number,
  limits: ResolvedLimits,
): { readonly fat: Uint32Array; readonly error?: string } {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const perSector = sectorSize >>> 2;
  const totalEntries = fatIds.length * perSector;
  if (totalEntries > limits.maxOleSectors * 2) {
    return { fat: new Uint32Array(0), error: "OLE2 FAT table exceeds sector limit." };
  }
  const fat = new Uint32Array(totalEntries);
  for (let i = 0; i < fatIds.length; i++) {
    const sid = fatIds[i] ?? 0;
    const off = sectorOffset(sid, sectorSize);
    if (off + sectorSize > buf.length) {
      return { fat: new Uint32Array(0), error: `OLE2 FAT sector ${sid} out of bounds.` };
    }
    for (let j = 0; j < perSector; j++) {
      fat[i * perSector + j] = view.getUint32(off + j * 4, true);
    }
  }
  return { fat };
}

/** Follow a cycle-checked FAT/MiniFAT sector chain up to `maxSectors`. */
export function walkChain(
  table: Uint32Array,
  startSector: number,
  maxSteps: number,
): { readonly chain: number[]; readonly error?: string } {
  const chain: number[] = [];
  const visited = new Set<number>();
  let current = startSector;
  while (current !== ENDOFCHAIN && current !== FREESECT) {
    if (current === FATSECT || current === DIFSECT || current > MAXREGSECT) {
      return { chain, error: `Invalid OLE2 sector pointer 0x${current.toString(16)}.` };
    }
    if (visited.has(current)) {
      return { chain, error: `Cycle detected in OLE2 FAT chain at sector ${current}.` };
    }
    if (chain.length >= maxSteps) {
      return { chain, error: "OLE2 sector chain exceeded configured limit." };
    }
    visited.add(current);
    chain.push(current);
    if (current >= table.length) {
      return { chain, error: `OLE2 sector ${current} exceeds FAT bounds.` };
    }
    current = table[current] ?? ENDOFCHAIN;
  }
  return { chain };
}

/** Read and concatenate a sector chain from the OLE2 buffer within `maxBytes`. */
export function readSectors(
  buf: Uint8Array,
  chain: readonly number[],
  sectorSize: number,
  maxBytes: number,
): { readonly data: Uint8Array; readonly error?: string } {
  const totalBytes = Math.min(chain.length * sectorSize, maxBytes);
  const out = new Uint8Array(totalBytes);
  let written = 0;
  for (const sid of chain) {
    if (written >= totalBytes) break;
    const off = sectorOffset(sid, sectorSize);
    if (off < 0 || off + sectorSize > buf.length) {
      return { data: new Uint8Array(0), error: `OLE2 stream sector ${sid} truncated or out of file bounds.` };
    }
    const avail = Math.min(sectorSize, totalBytes - written);
    out.set(buf.subarray(off, off + avail), written);
    written += avail;
  }
  return { data: out.subarray(0, written) };
}

function parseDirEntryAt(dirData: Uint8Array, view: DataView, base: number, majorVersion: number): Ole2DirectoryEntry | null {
  const objectType = dirData[base + 66] ?? 0;
  if (objectType === 0) return null;
  const nameByteLen = Math.min(view.getUint16(base + 64, true), 64);
  const rawName = nameByteLen >= 2 ? decodeUtf16Le(dirData, base, base + nameByteLen - 2) : "";
  const startSector = view.getUint32(base + 116, true);
  const sizeLow = view.getUint32(base + 120, true);
  const sizeHigh = majorVersion >= 4 ? view.getUint32(base + 124, true) : 0;
  const size = sizeHigh > 0 ? sizeHigh * 0x100000000 + sizeLow : sizeLow;
  return { name: rawName.replaceAll("\0", ""), objectType, startSector, size };
}

/** Decode all 128-byte directory entries from the OLE2 directory stream. */
export function parseDirectoryEntries(dirData: Uint8Array, majorVersion: number): Ole2DirectoryEntry[] {
  const entries: Ole2DirectoryEntry[] = [];
  const view = new DataView(dirData.buffer, dirData.byteOffset, dirData.byteLength);
  const count = Math.floor(dirData.length / 128);
  for (let i = 0; i < count; i++) {
    const entry = parseDirEntryAt(dirData, view, i * 128, majorVersion);
    if (entry) entries.push(entry);
  }
  return entries;
}

/** Load and decode the OLE2 MiniFAT table for small streams. */
export function loadMiniFat(
  buf: Uint8Array,
  fat: Uint32Array,
  header: ParsedHeader,
  limits: ResolvedLimits,
): { readonly miniFat: Uint32Array; readonly error?: string } {
  if (header.firstMiniFatSector === ENDOFCHAIN || header.firstMiniFatSector === FREESECT) {
    return { miniFat: new Uint32Array(0) };
  }
  const walked = walkChain(fat, header.firstMiniFatSector, Math.min(header.numMiniFatSectors + 8, limits.maxOleSectors));
  if (walked.error) return { miniFat: new Uint32Array(0), error: walked.error };
  const raw = readSectors(buf, walked.chain, header.sectorSize, limits.maxOleStreamBytes);
  if (raw.error) return { miniFat: new Uint32Array(0), error: raw.error };
  const count = raw.data.length >>> 2;
  const view = new DataView(raw.data.buffer, raw.data.byteOffset, raw.data.byteLength);
  const miniFat = new Uint32Array(count);
  for (let i = 0; i < count; i++) miniFat[i] = view.getUint32(i * 4, true);
  return { miniFat };
}


