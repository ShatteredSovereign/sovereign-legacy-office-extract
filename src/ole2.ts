/**
 * OLE2 Compound Binary File (CFB) stream reader and directory lookup.
 *
 * @packageDocumentation
 */
import type { ResolvedLimits } from "./types.js";
import {
  buildFatTable,
  collectFatSectorIds,
  isOle2Buffer,
  loadMiniFat,
  MAXREGSECT,
  parseDirectoryEntries,
  parseHeader,
  readSectors,
  walkChain,
  type Ole2Container,
  type Ole2DirectoryEntry,
  type Ole2ParseOutcome,
  type ParsedHeader,
} from "./ole2Tables.js";

export { isOle2Buffer, type Ole2Container, type Ole2DirectoryEntry, type Ole2ParseOutcome };

interface MiniStreamRequest {
  readonly miniContainer: Uint8Array;
  readonly miniFat: Uint32Array;
  readonly entry: Ole2DirectoryEntry;
  readonly miniSectorSize: number;
  readonly limits: ResolvedLimits;
}

function readMiniStream(req: MiniStreamRequest): Uint8Array | null {
  const maxSectors = Math.min(Math.ceil(req.entry.size / req.miniSectorSize) + 2, req.limits.maxOleSectors);
  const walked = walkChain(req.miniFat, req.entry.startSector, maxSectors);
  if (walked.error) return null;
  const needed = Math.min(req.entry.size, req.limits.maxOleStreamBytes);
  if (walked.chain.length * req.miniSectorSize < needed) return null;
  const out = new Uint8Array(needed);
  let written = 0;
  for (const msid of walked.chain) {
    if (written >= needed) break;
    const off = msid * req.miniSectorSize;
    if (off + req.miniSectorSize > req.miniContainer.length) return null;
    const avail = Math.min(req.miniSectorSize, needed - written);
    out.set(req.miniContainer.subarray(off, off + avail), written);
    written += avail;
  }
  return out;
}

function loadRootMiniContainer(
  buf: Uint8Array,
  fat: Uint32Array,
  header: ParsedHeader,
  ctx: { readonly entries: readonly Ole2DirectoryEntry[]; readonly limits: ResolvedLimits; readonly warnings: string[] },
): Uint8Array {
  const rootEntry = ctx.entries.find((e) => e.objectType === 5);
  if (!rootEntry || rootEntry.startSector > MAXREGSECT || rootEntry.size <= 0) {
    return new Uint8Array(0);
  }
  const rWalk = walkChain(fat, rootEntry.startSector, ctx.limits.maxOleSectors);
  if (rWalk.error) {
    ctx.warnings.push(rWalk.error);
    return new Uint8Array(0);
  }
  const rData = readSectors(buf, rWalk.chain, header.sectorSize, Math.min(rootEntry.size, ctx.limits.maxOleStreamBytes));
  return rData.error ? new Uint8Array(0) : rData.data;
}

interface StreamReaderCtx {
  readonly buf: Uint8Array;
  readonly fat: Uint32Array;
  readonly header: ParsedHeader;
  readonly miniContainer: Uint8Array;
  readonly miniFat: Uint32Array;
  readonly byLower: ReadonlyMap<string, Ole2DirectoryEntry>;
  readonly limits: ResolvedLimits;
}

function shouldUseMiniStream(ctx: StreamReaderCtx, entry: Ole2DirectoryEntry): boolean {
  return entry.size < ctx.header.miniStreamCutoff && ctx.miniContainer.length > 0 && ctx.miniFat.length > 0;
}

function readContainerStream(ctx: StreamReaderCtx, name: string): Uint8Array | null {
  const entry = ctx.byLower.get(name.toLowerCase());
  if (!entry || entry.size > ctx.limits.maxOleStreamBytes) return null;
  if (entry.size === 0) return new Uint8Array(0);
  if (shouldUseMiniStream(ctx, entry)) {
    return readMiniStream({
      miniContainer: ctx.miniContainer,
      miniFat: ctx.miniFat,
      entry,
      miniSectorSize: ctx.header.miniSectorSize,
      limits: ctx.limits,
    });
  }
  const maxSectors = Math.min(Math.ceil(entry.size / ctx.header.sectorSize) + 2, ctx.limits.maxOleSectors);
  const walked = walkChain(ctx.fat, entry.startSector, maxSectors);
  if (walked.error) return null;
  const raw = readSectors(ctx.buf, walked.chain, ctx.header.sectorSize, entry.size);
  if (raw.error || raw.data.length < entry.size) return null;
  return raw.data;
}

interface LoadedOle2Tables {
  readonly header: ParsedHeader;
  readonly fat: Uint32Array;
  readonly entries: Ole2DirectoryEntry[];
}

function loadOle2Tables(buf: Uint8Array, limits: ResolvedLimits): LoadedOle2Tables | { readonly reason: string } {
  const header = parseHeader(buf);
  if (typeof header === "string") return { reason: header };
  if (buf.length % header.sectorSize !== 0) {
    return { reason: "OLE2 file truncated (incomplete trailing sector)." };
  }
  const difat = collectFatSectorIds(buf, header, limits);
  if (difat.error) return { reason: difat.error };
  const fatRes = buildFatTable(buf, difat.ids, header.sectorSize, limits);
  if (fatRes.error) return { reason: fatRes.error };
  const dirWalk = walkChain(fatRes.fat, header.firstDirSector, limits.maxOleSectors);
  if (dirWalk.error) return { reason: dirWalk.error };
  const dirRaw = readSectors(buf, dirWalk.chain, header.sectorSize, limits.maxOleStreamBytes);
  if (dirRaw.error) return { reason: dirRaw.error };
  return { header, fat: fatRes.fat, entries: parseDirectoryEntries(dirRaw.data, header.majorVersion) };
}

/**
 * Parses an OLE2 CFBF container with cycle detection and strict sector/size bounds.
 */
export function parseOle2(buf: Uint8Array, limits: ResolvedLimits): Ole2ParseOutcome {
  const tables = loadOle2Tables(buf, limits);
  if ("reason" in tables) return { ok: false, reason: tables.reason, rejected: true };

  const { header, fat, entries } = tables;
  const warnings: string[] = [];
  const miniRes = loadMiniFat(buf, fat, header, limits);
  if (miniRes.error) warnings.push(miniRes.error);

  const miniContainer = loadRootMiniContainer(buf, fat, header, { entries, limits, warnings });
  const byLower = new Map<string, Ole2DirectoryEntry>();
  for (const e of entries) {
    if (e.objectType === 2) byLower.set(e.name.toLowerCase(), e);
  }
  const readerCtx: StreamReaderCtx = {
    buf, fat, header, miniContainer, miniFat: miniRes.miniFat, byLower, limits,
  };

  const container: Ole2Container = {
    sectorSize: header.sectorSize,
    miniSectorSize: header.miniSectorSize,
    miniStreamCutoff: header.miniStreamCutoff,
    entries,
    warnings,
    hasStream: (name: string) => byLower.has(name.toLowerCase()),
    readStream: (name: string) => readContainerStream(readerCtx, name),
  };
  return { ok: true, container };
}
