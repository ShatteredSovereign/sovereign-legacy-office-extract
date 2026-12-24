import { decodeUtf16Le } from "./encoding.js";
import type { ResolvedLimits } from "./types.js";

const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const;
const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;
const FATSECT = 0xfffffffd;
const DIFSECT = 0xfffffffc;
const MAXREGSECT = 0xfffffffa;

export interface Ole2DirectoryEntry {
  readonly name: string;
  readonly objectType: number;
  readonly startSector: number;
  readonly size: number;
}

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

interface ParsedHeader {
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

function parseHeader(buf: Uint8Array): ParsedHeader | string {
  if (buf.length < 512) return "OLE2 header truncated (fewer than 512 bytes).";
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
    numFatSectors: view.getUint32(44, true),
    firstDirSector: view.getUint32(48, true),
    miniStreamCutoff: view.getUint32(56, true) || 4096,
    firstMiniFatSector: view.getUint32(60, true),
    numMiniFatSectors: view.getUint32(64, true),
    firstDifatSector: view.getUint32(68, true),
    numDifatSectors: view.getUint32(72, true),
  };
}

function sectorOffset(sectorId: number, sectorSize: number): number {
  return (sectorId + 1) * sectorSize;
}

function collectFatSectorIds(
  buf: Uint8Array,
  header: ParsedHeader,
  limits: ResolvedLimits,
): { readonly ids: number[]; readonly error?: string } {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const ids: number[] = [];
  for (let i = 0; i < 109; i++) {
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

function buildFatTable(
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

function walkChain(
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

function readSectors(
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
    if (off < 0 || off >= buf.length) {
      return { data: new Uint8Array(0), error: `OLE2 stream sector ${sid} out of file bounds.` };
    }
    const avail = Math.min(sectorSize, buf.length - off, totalBytes - written);
    out.set(buf.subarray(off, off + avail), written);
    written += avail;
  }
  return { data: out.subarray(0, written) };
}

function parseDirectoryEntries(dirData: Uint8Array, majorVersion: number): Ole2DirectoryEntry[] {
  const entries: Ole2DirectoryEntry[] = [];
  const view = new DataView(dirData.buffer, dirData.byteOffset, dirData.byteLength);
  const count = Math.floor(dirData.length / 128);
  for (let i = 0; i < count; i++) {
    const base = i * 128;
    const objectType = dirData[base + 66] ?? 0;
    if (objectType === 0) continue;
    const nameByteLen = Math.min(view.getUint16(base + 64, true), 64);
    const rawName = nameByteLen >= 2 ? decodeUtf16Le(dirData, base, base + nameByteLen - 2) : "";
    const startSector = view.getUint32(base + 116, true);
    const sizeLow = view.getUint32(base + 120, true);
    const sizeHigh = majorVersion >= 4 ? view.getUint32(base + 124, true) : 0;
    const size = sizeHigh > 0 ? sizeHigh * 0x100000000 + sizeLow : sizeLow;
    entries.push({ name: rawName.replaceAll("\0", ""), objectType, startSector, size });
  }
  return entries;
}

function loadMiniFat(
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
  if (raw.error) return { miniFat: new Uint8Array(0) as unknown as Uint32Array, error: raw.error };
  const count = raw.data.length >>> 2;
  const view = new DataView(raw.data.buffer, raw.data.byteOffset, raw.data.byteLength);
  const miniFat = new Uint32Array(count);
  for (let i = 0; i < count; i++) miniFat[i] = view.getUint32(i * 4, true);
  return { miniFat };
}

function readMiniStream(
  miniContainer: Uint8Array,
  miniFat: Uint32Array,
  entry: Ole2DirectoryEntry,
  miniSectorSize: number,
  limits: ResolvedLimits,
): Uint8Array | null {
  const maxSectors = Math.min(Math.ceil(entry.size / miniSectorSize) + 2, limits.maxOleSectors);
  const walked = walkChain(miniFat, entry.startSector, maxSectors);
  if (walked.error) return null;
  const cap = Math.min(entry.size, limits.maxOleStreamBytes);
  const out = new Uint8Array(cap);
  let written = 0;
  for (const msid of walked.chain) {
    if (written >= cap) break;
    const off = msid * miniSectorSize;
    if (off >= miniContainer.length) break;
    const avail = Math.min(miniSectorSize, miniContainer.length - off, cap - written);
    out.set(miniContainer.subarray(off, off + avail), written);
    written += avail;
  }
  return out.subarray(0, written);
}

/**
 * Parses an OLE2 CFBF container with cycle detection and strict sector/size bounds.
 */
export function parseOle2(buf: Uint8Array, limits: ResolvedLimits): Ole2ParseOutcome {
  const header = parseHeader(buf);
  if (typeof header === "string") {
    return { ok: false, reason: header, rejected: true };
  }
  const difat = collectFatSectorIds(buf, header, limits);
  if (difat.error) return { ok: false, reason: difat.error, rejected: true };
  const fatRes = buildFatTable(buf, difat.ids, header.sectorSize, limits);
  if (fatRes.error) return { ok: false, reason: fatRes.error, rejected: true };

  const dirWalk = walkChain(fatRes.fat, header.firstDirSector, limits.maxOleSectors);
  if (dirWalk.error) return { ok: false, reason: dirWalk.error, rejected: true };
  const dirRaw = readSectors(buf, dirWalk.chain, header.sectorSize, limits.maxOleStreamBytes);
  if (dirRaw.error) return { ok: false, reason: dirRaw.error, rejected: true };

  const entries = parseDirectoryEntries(dirRaw.data, header.majorVersion);
  const warnings: string[] = [];
  const miniRes = loadMiniFat(buf, fatRes.fat, header, limits);
  if (miniRes.error) warnings.push(miniRes.error);

  const rootEntry = entries.find((e) => e.objectType === 5);
  let miniContainer: Uint8Array = new Uint8Array(0);
  if (rootEntry && rootEntry.startSector <= MAXREGSECT && rootEntry.size > 0) {
    const rWalk = walkChain(fatRes.fat, rootEntry.startSector, limits.maxOleSectors);
    if (!rWalk.error) {
      const rData = readSectors(buf, rWalk.chain, header.sectorSize, Math.min(rootEntry.size, limits.maxOleStreamBytes));
      if (!rData.error) miniContainer = rData.data;
    } else {
      warnings.push(rWalk.error);
    }
  }

  const byLower = new Map<string, Ole2DirectoryEntry>();
  for (const e of entries) {
    if (e.objectType === 2) byLower.set(e.name.toLowerCase(), e);
  }

  const container: Ole2Container = {
    sectorSize: header.sectorSize,
    miniSectorSize: header.miniSectorSize,
    miniStreamCutoff: header.miniStreamCutoff,
    entries,
    warnings,
    hasStream(name: string): boolean {
      return byLower.has(name.toLowerCase());
    },
    readStream(name: string): Uint8Array | null {
      const entry = byLower.get(name.toLowerCase());
      if (!entry) return null;
      if (entry.size === 0) return new Uint8Array(0);
      if (entry.size > limits.maxOleStreamBytes) return null;
      if (entry.size < header.miniStreamCutoff && miniContainer.length > 0 && miniRes.miniFat.length > 0) {
        return readMiniStream(miniContainer, miniRes.miniFat, entry, header.miniSectorSize, limits);
      }
      const maxSectors = Math.min(Math.ceil(entry.size / header.sectorSize) + 2, limits.maxOleSectors);
      const walked = walkChain(fatRes.fat, entry.startSector, maxSectors);
      if (walked.error) return null;
      const raw = readSectors(buf, walked.chain, header.sectorSize, entry.size);
      return raw.error ? null : raw.data;
    },
  };

  return { ok: true, container };
}
