/**
 * BIFF8 record reader, SST parser, RK number decoder, and cached-formula extractor.
 *
 * @packageDocumentation
 */
import { decodeCp1252, decodeUtf16Le } from "./encoding.js";

export const REC_BOF = 0x0809;
export const REC_EOF = 0x000a;
export const REC_FILEPASS = 0x002f;
export const REC_CONTINUE = 0x003c;
export const REC_BOUNDSHEET = 0x0085;
export const REC_SST = 0x00fc;
export const REC_LABELSST = 0x00fd;
export const REC_LABEL = 0x0204;
export const REC_NUMBER = 0x0203;
export const REC_RK = 0x027e;
export const REC_MULRK = 0x00bd;
export const REC_FORMULA = 0x0006;
export const REC_STRING = 0x0207;
export const REC_BOOLERR = 0x0205;

/** One raw BIFF8 record header and payload slice. */
export interface BiffRecord {
  readonly opcode: number;
  readonly offset: number;
  readonly data: Uint8Array;
}

/** Worksheet name and BOF stream offset parsed from a BOUNDSHEET record. */
export interface BoundSheet {
  readonly offset: number;
  readonly name: string;
}

const DEFAULT_MAX_BIFF_RECORDS = 500_000;

/** Read sequential BIFF8 records from `stream` starting at `startOffset`. */
export function readRecords(stream: Uint8Array, startOffset = 0, maxRecords = DEFAULT_MAX_BIFF_RECORDS): BiffRecord[] {
  const records: BiffRecord[] = [];
  const view = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  let pos = startOffset;
  while (pos + 4 <= stream.length && records.length < maxRecords) {
    const opcode = view.getUint16(pos, true);
    const len = view.getUint16(pos + 2, true);
    if (pos + 4 + len > stream.length) break;
    records.push({ opcode, offset: pos, data: stream.subarray(pos + 4, pos + 4 + len) });
    pos += 4 + len;
  }
  return records;
}

/** Decode a BIFF8 short string (1-byte length prefix) at `offset`. */
export function decodeShortBiff8String(data: Uint8Array, offset: number): string {
  if (offset + 2 > data.length) return "";
  const cch = data[offset] ?? 0;
  const flags = data[offset + 1] ?? 0;
  const isUtf16 = (flags & 0x01) !== 0;
  const strStart = offset + 2;
  if (isUtf16) return decodeUtf16Le(data, strStart, strStart + cch * 2);
  return decodeCp1252(data, strStart, strStart + cch);
}

/** Decode a BIFF8 long string (2-byte length prefix) with optional rich-text/phonetic runs. */
export function decodeLongBiff8String(data: Uint8Array, offset: number): string {
  if (offset + 3 > data.length) return "";
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const cch = view.getUint16(offset, true);
  const flags = data[offset + 2] ?? 0;
  let pos = offset + 3;
  if ((flags & 0x08) !== 0) pos += 2;
  if ((flags & 0x04) !== 0) pos += 4;
  const isUtf16 = (flags & 0x01) !== 0;
  if (isUtf16) return decodeUtf16Le(data, pos, pos + cch * 2);
  return decodeCp1252(data, pos, pos + cch);
}

class SstCursor {
  private recIdx = 0;
  private pos = 0;
  private readonly chunks: readonly Uint8Array[];

  constructor(chunks: readonly Uint8Array[]) {
    this.chunks = chunks;
  }

  hasMore(): boolean {
    return this.recIdx < this.chunks.length;
  }

  readByte(): number | null {
    while (this.recIdx < this.chunks.length) {
      const chunk = this.chunks[this.recIdx];
      if (!chunk || this.pos >= chunk.length) {
        this.recIdx++;
        this.pos = 0;
        continue;
      }
      const b = chunk[this.pos] ?? 0;
      this.pos++;
      return b;
    }
    return null;
  }

  readUint16(): number | null {
    const b0 = this.readByte();
    const b1 = this.readByte();
    if (b0 === null || b1 === null) return null;
    return b0 | (b1 << 8);
  }

  readUint32(): number | null {
    const w0 = this.readUint16();
    const w1 = this.readUint16();
    if (w0 === null || w1 === null) return null;
    return (w0 | (w1 << 16)) >>> 0;
  }

  skip(n: number): void {
    let rem = n;
    while (rem > 0 && this.recIdx < this.chunks.length) {
      const chunk = this.chunks[this.recIdx];
      if (!chunk) break;
      const avail = chunk.length - this.pos;
      if (avail <= 0) {
        this.recIdx++;
        this.pos = 0;
      } else if (avail >= rem) {
        this.pos += rem;
        rem = 0;
      } else {
        rem -= avail;
        this.recIdx++;
        this.pos = 0;
      }
    }
  }

  private advanceContinuation(): boolean | null {
    this.recIdx++;
    this.pos = 0;
    const contFlag = this.readByte();
    return contFlag === null ? null : (contFlag & 0x01) !== 0;
  }

  private takeCharsFromChunk(chunk: Uint8Array, remaining: number, isUtf16: boolean): { text: string; taken: number } {
    const bytesPerChar = isUtf16 ? 2 : 1;
    const take = Math.min(remaining, Math.floor((chunk.length - this.pos) / bytesPerChar));
    if (take <= 0) {
      this.recIdx++;
      this.pos = 0;
      return { text: "", taken: 0 };
    }
    const end = this.pos + take * bytesPerChar;
    const text = isUtf16 ? decodeUtf16Le(chunk, this.pos, end) : decodeCp1252(chunk, this.pos, end);
    this.pos = end;
    return { text, taken: take };
  }

  readStringChars(cch: number, initialUtf16: boolean): string {
    let isUtf16 = initialUtf16;
    let remaining = cch;
    let out = "";
    while (remaining > 0 && this.recIdx < this.chunks.length) {
      const chunk = this.chunks[this.recIdx];
      if (!chunk || this.pos >= chunk.length) {
        const nextFlag = this.advanceContinuation();
        if (nextFlag === null) break;
        isUtf16 = nextFlag;
        continue;
      }
      const step = this.takeCharsFromChunk(chunk, remaining, isUtf16);
      out += step.text;
      remaining -= step.taken;
    }
    return out;
  }
}

function readOptionalSstMeta(cursor: SstCursor, flags: number): number {
  const richBytes = (flags & 0x08) !== 0 ? (cursor.readUint16() ?? 0) * 4 : 0;
  const extBytes = (flags & 0x04) !== 0 ? (cursor.readUint32() ?? 0) : 0;
  return richBytes + extBytes;
}

function readNextSstEntry(cursor: SstCursor): string | null {
  const cch = cursor.readUint16();
  const flags = cursor.readByte();
  if (cch === null || flags === null) return null;
  const trailingBytes = readOptionalSstMeta(cursor, flags);
  const str = cursor.readStringChars(cch, (flags & 0x01) !== 0);
  if (trailingBytes > 0) cursor.skip(trailingBytes);
  return str;
}

function collectSstChunks(records: readonly BiffRecord[], sstIndex: number, first: Uint8Array): Uint8Array[] {
  const chunks: Uint8Array[] = [first];
  for (let i = sstIndex + 1; i < records.length; i++) {
    const next = records[i];
    if (!next || next.opcode !== REC_CONTINUE) break;
    chunks.push(next.data);
  }
  return chunks;
}

/** Parse the Excel Shared String Table (SST) across CONTINUE records. */
export function parseSst(records: readonly BiffRecord[], sstIndex: number, maxStrings: number): string[] {
  const sstRec = records[sstIndex];
  if (!sstRec || sstRec.data.length < 8) return [];
  const cursor = new SstCursor(collectSstChunks(records, sstIndex, sstRec.data));
  cursor.skip(4);
  const uniqueCount = Math.min(cursor.readUint32() ?? 0, maxStrings);
  const out: string[] = [];
  for (let i = 0; i < uniqueCount && cursor.hasMore(); i++) {
    const entry = readNextSstEntry(cursor);
    if (entry === null) break;
    out.push(entry);
  }
  return out;
}

/** Decode a 32-bit packed Excel RK numeric value into a JS number. */
export function decodeRk(rk: number): number {
  const div100 = (rk & 0x01) !== 0;
  const isInt = (rk & 0x02) !== 0;
  let val: number;
  if (isInt) {
    val = rk >> 2;
  } else {
    const buf = new ArrayBuffer(8);
    const view = new DataView(buf);
    view.setUint32(4, rk & 0xfffffffc, true);
    view.setUint32(0, 0, true);
    val = view.getFloat64(0, true);
  }
  return div100 ? val / 100 : val;
}

/** Format an extracted Excel numeric cell value cleanly as text. */
export function formatNum(n: number): string {
  if (!Number.isFinite(n)) return "";
  return String(n);
}

/** Extract the cached numeric, boolean, error, or string result from a FORMULA record. */
export function decodeFormulaCached(data: Uint8Array): { readonly value: string | null; readonly expectsString: boolean } {
  if (data.length < 14) return { value: null, expectsString: false };
  const b6 = data[12] ?? 0;
  const b7 = data[13] ?? 0;
  if (b6 === 0xff && b7 === 0xff) {
    const kind = data[6] ?? 0;
    if (kind === 0) return { value: null, expectsString: true };
    if (kind === 1) return { value: (data[8] ?? 0) !== 0 ? "TRUE" : "FALSE", expectsString: false };
    if (kind === 2) return { value: "#ERR", expectsString: false };
    return { value: "", expectsString: false };
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return { value: formatNum(view.getFloat64(6, true)), expectsString: false };
}

