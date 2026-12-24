import { deflateRawSync } from "node:zlib";

const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;
const FATSECT = 0xfffffffd;

function encodeUtf16Le(str: string): Uint8Array {
  const out = new Uint8Array(str.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < str.length; i++) view.setUint16(i * 2, str.charCodeAt(i), true);
  return out;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

/**
 * Builds a valid MS-CFB v3 OLE2 container (512-byte sectors).
 */
export function buildOle2(
  streams: Record<string, Uint8Array>,
  opts: { readonly fatCycle?: boolean; readonly useMiniStream?: boolean } = {},
): Uint8Array {
  const sectorSize = 512;
  const entries: { name: string; type: number; start: number; size: number }[] = [
    { name: "Root Entry", type: 5, start: ENDOFCHAIN, size: 0 },
  ];

  // Sector 0 = FAT, Sector 1 = Directory, Sectors 2+ = stream data (or mini-FAT/mini-stream)
  const dataSectors: Uint8Array[] = [];
  const fatNext = new Map<number, number>();
  let nextSector = 2;

  const miniChunks: Uint8Array[] = [];
  const miniFat: number[] = [];
  let nextMiniSector = 0;

  for (const [name, data] of Object.entries(streams)) {
    if (opts.useMiniStream && data.length > 0 && data.length < 4096) {
      const mCount = Math.ceil(data.length / 64);
      const startMini = nextMiniSector;
      for (let i = 0; i < mCount; i++) {
        const chunk = new Uint8Array(64);
        chunk.set(data.subarray(i * 64, Math.min(data.length, (i + 1) * 64)));
        miniChunks.push(chunk);
        miniFat.push(i + 1 < mCount ? startMini + i + 1 : ENDOFCHAIN);
        nextMiniSector++;
      }
      entries.push({ name, type: 2, start: startMini, size: data.length });
    } else if (data.length === 0) {
      entries.push({ name, type: 2, start: ENDOFCHAIN, size: 0 });
    } else {
      const count = Math.ceil(data.length / sectorSize);
      const start = nextSector;
      for (let i = 0; i < count; i++) {
        const sec = new Uint8Array(sectorSize);
        sec.set(data.subarray(i * sectorSize, Math.min(data.length, (i + 1) * sectorSize)));
        dataSectors.push(sec);
        fatNext.set(start + i, i + 1 < count ? start + i + 1 : ENDOFCHAIN);
        nextSector++;
      }
      entries.push({ name, type: 2, start, size: data.length });
    }
  }

  let firstMiniFatSector = ENDOFCHAIN;
  let numMiniFatSectors = 0;
  if (miniChunks.length > 0) {
    const miniContainer = concatBytes(miniChunks);
    const rCount = Math.ceil(miniContainer.length / sectorSize);
    const rStart = nextSector;
    for (let i = 0; i < rCount; i++) {
      const sec = new Uint8Array(sectorSize);
      sec.set(miniContainer.subarray(i * sectorSize, Math.min(miniContainer.length, (i + 1) * sectorSize)));
      dataSectors.push(sec);
      fatNext.set(rStart + i, i + 1 < rCount ? rStart + i + 1 : ENDOFCHAIN);
      nextSector++;
    }
    const rootEntry = entries[0];
    if (rootEntry) {
      rootEntry.start = rStart;
      rootEntry.size = miniContainer.length;
    }

    const mfSec = new Uint8Array(sectorSize);
    const mfView = new DataView(mfSec.buffer);
    for (let i = 0; i < 128; i++) mfView.setUint32(i * 4, miniFat[i] ?? FREESECT, true);
    firstMiniFatSector = nextSector;
    numMiniFatSectors = 1;
    dataSectors.push(mfSec);
    fatNext.set(firstMiniFatSector, ENDOFCHAIN);
  }

  const totalSectors = 2 + dataSectors.length;
  const out = new Uint8Array((1 + totalSectors) * sectorSize);
  const view = new DataView(out.buffer);

  // Header
  const magic = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  for (let i = 0; i < 8; i++) out[i] = magic[i] ?? 0;
  view.setUint16(24, 0x003e, true);
  view.setUint16(26, 0x0003, true);
  view.setUint16(28, 0xfffe, true);
  view.setUint16(30, 9, true);
  view.setUint16(32, 6, true);
  view.setUint32(44, 1, true); // numFatSectors
  view.setUint32(48, 1, true); // firstDirSector
  view.setUint32(56, 4096, true); // miniStreamCutoff
  view.setUint32(60, firstMiniFatSector, true);
  view.setUint32(64, numMiniFatSectors, true);
  view.setUint32(68, ENDOFCHAIN, true); // firstDifat
  view.setUint32(72, 0, true);
  view.setUint32(76, 0, true); // FAT sector 0
  for (let i = 1; i < 109; i++) view.setUint32(76 + i * 4, FREESECT, true);

  // Sector 0: FAT
  const fatOff = sectorSize;
  for (let i = 0; i < 128; i++) view.setUint32(fatOff + i * 4, FREESECT, true);
  view.setUint32(fatOff + 0 * 4, FATSECT, true);
  view.setUint32(fatOff + 1 * 4, opts.fatCycle ? 1 : ENDOFCHAIN, true);
  for (const [sid, next] of fatNext.entries()) {
    view.setUint32(fatOff + sid * 4, next, true);
  }

  // Sector 1: Directory (up to 4 entries in 1 sector)
  const dirOff = 2 * sectorSize;
  for (let i = 0; i < Math.min(entries.length, 4); i++) {
    const e = entries[i];
    if (!e) continue;
    const base = dirOff + i * 128;
    const nameBytes = encodeUtf16Le(e.name);
    out.set(nameBytes.subarray(0, 62), base);
    view.setUint16(base + 64, Math.min(nameBytes.length + 2, 64), true);
    out[base + 66] = e.type;
    view.setUint32(base + 116, e.start, true);
    view.setUint32(base + 120, e.size, true);
  }

  // Sectors 2+: data
  for (let i = 0; i < dataSectors.length; i++) {
    const sec = dataSectors[i];
    if (sec) out.set(sec, (3 + i) * sectorSize);
  }
  return out;
}

/**
 * Builds a valid Word 97-2003 (.doc) OLE2 buffer with FIB + CLX PlcPcd.
 */
export function buildValidDoc(
  text: string,
  opts: { readonly unicode?: boolean; readonly encrypted?: boolean; readonly damagedClx?: boolean; readonly table1?: boolean } = {},
): Uint8Array {
  const textOff = 0x200;
  const textBytes = opts.unicode
    ? encodeUtf16Le(text)
    : Uint8Array.from([...text].map((c) => c.charCodeAt(0) & 0xff));

  const wordDoc = new Uint8Array(textOff + textBytes.length + 64);
  const wv = new DataView(wordDoc.buffer);
  wv.setUint16(0, 0xa5ec, true);
  let flags = 0;
  if (opts.encrypted) flags |= 0x0100;
  if (opts.table1) flags |= 0x0200;
  wv.setUint16(10, flags, true);
  wv.setUint16(32, 14, true); // csw = 14 -> lwStart = 62
  wv.setUint16(62, 22, true); // cslw = 22 -> fibRgLwStart = 64, ccpText at 76 (0x4C)
  wv.setUint32(76, text.length, true);
  const fcLcbCountOff = 64 + 22 * 4; // 152
  wv.setUint16(fcLcbCountOff, 93, true);
  const clxOff = fcLcbCountOff + 2 + 33 * 8; // 418 (0x1A2)

  wordDoc.set(textBytes, textOff);

  // Build CLX: 1 Prc (3 bytes) + Pcdt (1 + 4 + 16 = 21 bytes)
  const clx = new Uint8Array(24);
  const cv = new DataView(clx.buffer);
  if (opts.damagedClx) {
    clx.fill(0xff);
  } else {
    clx[0] = 0x01; // Prc
    cv.setUint16(1, 0, true);
    clx[3] = 0x02; // Pcdt
    cv.setUint32(4, 16, true); // lcbPcdt = 16 -> 1 piece
    cv.setUint32(8, 0, true); // aCP[0]
    cv.setUint32(12, text.length, true); // aCP[1]
    const fc = opts.unicode ? textOff : ((textOff << 1) | 0x40000000) >>> 0;
    cv.setUint32(16 + 2, fc, true);
  }

  wv.setUint32(clxOff, 0, true);
  wv.setUint32(clxOff + 4, clx.length, true);

  const tableName = opts.table1 ? "1Table" : "0Table";
  return buildOle2({ WordDocument: wordDoc, [tableName]: clx });
}

function biffRec(opcode: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + payload.length);
  const v = new DataView(out.buffer);
  v.setUint16(0, opcode, true);
  v.setUint16(2, payload.length, true);
  out.set(payload, 4);
  return out;
}

/**
 * Builds a valid Excel 97-2003 BIFF8 (.xls) OLE2 buffer.
 */
export function buildValidXls(opts: { readonly encrypted?: boolean; readonly continueSst?: boolean } = {}): Uint8Array {
  const globals: Uint8Array[] = [biffRec(0x0809, new Uint8Array(16))];
  if (opts.encrypted) {
    globals.push(biffRec(0x002f, new Uint8Array(8)));
  }

  // SST with 2 strings: "Account" and "Quarterly Revenue" (optionally split across CONTINUE)
  const s0 = "Account";
  const s1a = "Quarterly ";
  const s1b = "Revenue";
  const sstHeader = new Uint8Array(8);
  new DataView(sstHeader.buffer).setUint32(0, 2, true);
  new DataView(sstHeader.buffer).setUint32(4, 2, true);

  const mkStr = (s: string): Uint8Array => {
    const b = new Uint8Array(3 + s.length);
    new DataView(b.buffer).setUint16(0, s.length, true);
    b[2] = 0;
    for (let i = 0; i < s.length; i++) b[3 + i] = s.charCodeAt(i);
    return b;
  };

  let sstRecs: Uint8Array[];
  if (opts.continueSst) {
    const part1 = new Uint8Array(3 + s1a.length);
    new DataView(part1.buffer).setUint16(0, s1a.length + s1b.length, true);
    part1[2] = 0;
    for (let i = 0; i < s1a.length; i++) part1[3 + i] = s1a.charCodeAt(i);
    const part2 = new Uint8Array(1 + s1b.length);
    part2[0] = 0;
    for (let i = 0; i < s1b.length; i++) part2[1 + i] = s1b.charCodeAt(i);
    sstRecs = [biffRec(0x00fc, concatBytes([sstHeader, mkStr(s0), part1])), biffRec(0x003c, part2)];
  } else {
    sstRecs = [biffRec(0x00fc, concatBytes([sstHeader, mkStr(s0), mkStr(s1a + s1b)]))];
  }

  const sheetName = "Ledger";
  const bsPayload = new Uint8Array(8 + sheetName.length);
  bsPayload[6] = sheetName.length;
  bsPayload[7] = 0;
  for (let i = 0; i < sheetName.length; i++) bsPayload[8 + i] = sheetName.charCodeAt(i);
  const bsPlaceholder = biffRec(0x0085, bsPayload);

  const eofRec = biffRec(0x000a, new Uint8Array(0));
  const globalPrefix = concatBytes([...globals, bsPlaceholder, ...sstRecs, eofRec]);
  const sheetOffset = globalPrefix.length;

  // Patch BOUNDSHEET offset
  new DataView(bsPayload.buffer).setUint32(0, sheetOffset, true);
  const globalBlock = concatBytes([...globals, biffRec(0x0085, bsPayload), ...sstRecs, eofRec]);

  // Sheet records: LABELSST(0,0)=0, LABELSST(0,1)=1, NUMBER(1,0)=1250.5, RK(1,1)=42, MULRK(2,0..1)=10,20, FORMULA(3,0)=string "OK", LABEL(4,0)="Total", BOOLERR(4,1)=TRUE
  const labelSst = (r: number, c: number, idx: number): Uint8Array => {
    const p = new Uint8Array(10);
    const v = new DataView(p.buffer);
    v.setUint16(0, r, true); v.setUint16(2, c, true); v.setUint32(6, idx, true);
    return biffRec(0x00fd, p);
  };
  const numRec = (r: number, c: number, val: number): Uint8Array => {
    const p = new Uint8Array(14);
    const v = new DataView(p.buffer);
    v.setUint16(0, r, true); v.setUint16(2, c, true); v.setFloat64(6, val, true);
    return biffRec(0x0203, p);
  };
  const rkRec = (r: number, c: number, intVal: number): Uint8Array => {
    const p = new Uint8Array(10);
    const v = new DataView(p.buffer);
    v.setUint16(0, r, true); v.setUint16(2, c, true); v.setUint32(6, ((intVal << 2) | 0x02) >>> 0, true);
    return biffRec(0x027e, p);
  };
  const mulRk = (r: number, firstCol: number, vals: number[]): Uint8Array => {
    const p = new Uint8Array(4 + vals.length * 6 + 2);
    const v = new DataView(p.buffer);
    v.setUint16(0, r, true); v.setUint16(2, firstCol, true);
    for (let i = 0; i < vals.length; i++) {
      v.setUint32(4 + i * 6 + 2, (((vals[i] ?? 0) << 2) | 0x02) >>> 0, true);
    }
    v.setUint16(p.length - 2, firstCol + vals.length - 1, true);
    return biffRec(0x00bd, p);
  };
  const formulaStr = (r: number, c: number): Uint8Array => {
    const p = new Uint8Array(22);
    const v = new DataView(p.buffer);
    v.setUint16(0, r, true); v.setUint16(2, c, true);
    p[6] = 0; p[12] = 0xff; p[13] = 0xff;
    return biffRec(0x0006, p);
  };
  const strRec = (s: string): Uint8Array => biffRec(0x0207, mkStr(s));
  const labelRec = (r: number, c: number, s: string): Uint8Array => {
    const p = new Uint8Array(6 + 3 + s.length);
    const v = new DataView(p.buffer);
    v.setUint16(0, r, true); v.setUint16(2, c, true);
    p.set(mkStr(s), 6);
    return biffRec(0x0204, p);
  };
  const boolRec = (r: number, c: number, val: boolean): Uint8Array => {
    const p = new Uint8Array(8);
    const v = new DataView(p.buffer);
    v.setUint16(0, r, true); v.setUint16(2, c, true); p[6] = val ? 1 : 0; p[7] = 0;
    return biffRec(0x0205, p);
  };

  const sheetBlock = concatBytes([
    biffRec(0x0809, new Uint8Array(16)),
    labelSst(0, 0, 0),
    labelSst(0, 1, 1),
    numRec(1, 0, 1250.5),
    rkRec(1, 1, 42),
    mulRk(2, 0, [10, 20]),
    formulaStr(3, 0),
    strRec("OK"),
    labelRec(4, 0, "Total"),
    boolRec(4, 1, true),
    eofRec,
  ]);

  return buildOle2({ Workbook: concatBytes([globalBlock, sheetBlock]) });
}

function pptRec(recVer: number, recType: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length);
  const v = new DataView(out.buffer);
  v.setUint16(0, recVer & 0x0f, true);
  v.setUint16(2, recType, true);
  v.setUint32(4, payload.length, true);
  out.set(payload, 8);
  return out;
}

/**
 * Builds a valid PowerPoint 97-2003 (.ppt) OLE2 buffer.
 */
export function buildValidPpt(
  slides: readonly string[],
  opts: { readonly encryptedStream?: boolean; readonly encryptedRecord?: boolean; readonly deepNesting?: number } = {},
): Uint8Array {
  let docStream: Uint8Array;
  if (opts.encryptedRecord) {
    docStream = pptRec(0x0f, 0x2f14, new Uint8Array(8));
  } else if (opts.deepNesting) {
    let inner: Uint8Array = pptRec(0x00, 0x0fa8, new TextEncoder().encode("Deep"));
    for (let i = 0; i < opts.deepNesting; i++) inner = pptRec(0x0f, 0x03ee, inner);
    docStream = inner;
  } else {
    const parts = slides.map((txt, idx) => {
      const atom = idx % 2 === 0
        ? pptRec(0x00, 0x0fa0, encodeUtf16Le(txt))
        : pptRec(0x00, 0x0fa8, Uint8Array.from([...txt].map((c) => c.charCodeAt(0) & 0xff)));
      return pptRec(0x0f, 0x03ee, atom);
    });
    docStream = concatBytes(parts);
  }
  const streams: Record<string, Uint8Array> = { "PowerPoint Document": docStream };
  if (opts.encryptedStream) streams["EncryptedSummary"] = new Uint8Array(16);
  return buildOle2(streams);
}

export interface ZipEntryInput {
  readonly name: string;
  readonly data: Uint8Array;
  readonly compress?: boolean;
  readonly fakeUncompSize?: number;
  readonly encrypted?: boolean;
}

/**
 * Builds a valid ZIP archive buffer (for ODF, OOXML, and hostile ZIP tests).
 */
export function buildZip(entries: readonly ZipEntryInput[]): Uint8Array {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;
  const enc = new TextEncoder();

  for (const e of entries) {
    const nameBytes = enc.encode(e.name);
    const method = e.compress ? 8 : 0;
    const payload = e.compress ? deflateRawSync(e.data) : e.data;
    const uncompSize = e.fakeUncompSize ?? e.data.length;
    const flags = e.encrypted ? 0x01 : 0x00;

    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, payload.length, true);
    lv.setUint32(22, uncompSize, true);
    lv.setUint16(26, nameBytes.length, true);
    lfh.set(nameBytes, 30);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, payload.length, true);
    cv.setUint32(24, uncompSize, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);

    localParts.push(lfh, payload);
    cdParts.push(cd);
    offset += lfh.length + payload.length;
  }

  const cdBytes = concatBytes(cdParts);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdBytes.length, true);
  ev.setUint32(16, offset, true);

  return concatBytes([...localParts, cdBytes, eocd]);
}

export function buildOdf(mime: string, contentXml: string, manifestXml?: string): Uint8Array {
  const enc = new TextEncoder();
  const entries: ZipEntryInput[] = [
    { name: "mimetype", data: enc.encode(mime) },
    { name: "content.xml", data: enc.encode(contentXml), compress: true },
    {
      name: "META-INF/manifest.xml",
      data: enc.encode(manifestXml ?? '<?xml version="1.0"?><manifest:manifest/>'),
      compress: true,
    },
  ];
  return buildZip(entries);
}
