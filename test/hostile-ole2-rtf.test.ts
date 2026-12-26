import { describe, expect, it } from "vitest";
import { extractBuffer, parseOle2 } from "../src/index.js";
import { DEFAULT_LIMITS } from "../src/types.js";
import { buildOle2, buildValidDoc, buildValidPpt, buildValidXls } from "./helpers.js";

const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;

function clone(buf: Uint8Array): Uint8Array {
  return new Uint8Array(buf);
}

function expectRejected(buf: Uint8Array, pattern?: RegExp): void {
  const res = extractBuffer(buf);
  expect(res.ok).toBe(false);
  expect(["rejected", "encrypted", "unsupported"]).toContain(res.status);
  expect(res.reviewRequired).toBe(true);
  if (pattern) expect(res.warnings.join(" ")).toMatch(pattern);
}

describe("hostile and corrupt OLE2 / RTF fail-closed handling", () => {
  it("rejects truncated OLE2 headers, incomplete sectors, and out-of-bounds FAT offsets", () => {
    const truncHeader = extractBuffer(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
    expect(truncHeader.ok).toBe(false);
    expect(truncHeader.status).toBe("rejected");
    expectRejected(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), /truncated/i);

    const doc = buildValidDoc("Hello world payload");
    expectRejected(doc.subarray(0, doc.length - 1), /truncated/i);
    expectRejected(doc.subarray(0, 512), /FAT sector|truncated|out of bounds/i);
    expectRejected(buildValidXls().subarray(0, buildValidXls().length - 1), /truncated/i);
    expectRejected(buildValidPpt(["Slide"]).subarray(0, buildValidPpt(["Slide"]).length - 1), /truncated/i);

    const fatOob = clone(doc);
    new DataView(fatOob.buffer).setUint32(76, 99999, true);
    expectRejected(fatOob, /FAT sector 99999 out of bounds/i);

    const dirOob = clone(doc);
    new DataView(dirOob.buffer).setUint32(48, 99999, true);
    expectRejected(dirOob, /exceeds FAT bounds|out of/i);
  });

  it("rejects cyclic DIFAT and MiniFAT chains without hanging", () => {
    expect(extractBuffer(buildValidDoc("Hello")).ok).toBe(true);
    const base = clone(buildValidDoc("Hello"));
    const difat = new Uint8Array(base.length + 512);
    difat.set(base);
    const dv = new DataView(difat.buffer);
    dv.setUint32(68, 2, true);
    dv.setUint32(72, 2, true);
    const difatOff = 1536;
    for (let i = 0; i < 127; i++) dv.setUint32(difatOff + i * 4, FREESECT, true);
    dv.setUint32(difatOff + 127 * 4, 2, true);
    expectRejected(difat, /Cycle detected in OLE2 DIFAT chain/i);

    const difatOob = clone(base);
    new DataView(difatOob.buffer).setUint32(68, 99999, true);
    new DataView(difatOob.buffer).setUint32(72, 1, true);
    expectRejected(difatOob, /DIFAT sector out of bounds/i);

    const mini = clone(buildOle2({ WordDocument: new TextEncoder().encode("TinyMini") }, { useMiniStream: true }));
    const mv = new DataView(mini.buffer);
    const mfSid = mv.getUint32(60, true);
    mv.setUint32((mfSid + 1) * 512, 0, true);
    expectRejected(mini, /unreadable|Cycle detected/i);

    const miniFatCycle = clone(buildOle2({ WordDocument: new TextEncoder().encode("TinyMini") }, { useMiniStream: true }));
    const fv = new DataView(miniFatCycle.buffer);
    const miniFatSid = fv.getUint32(60, true);
    fv.setUint32(512 + miniFatSid * 4, miniFatSid, true);
    expectRejected(miniFatCycle, /Cycle detected/i);
  });

  it("rejects absurd stream sizes, short FAT chains, and encrypted or non-OLE2 inputs", () => {
    const huge = clone(buildValidDoc("Hello"));
    new DataView(huge.buffer).setUint32(1024 + 128 + 120, 0xffffffff, true);
    expectRejected(huge, /unreadable|exceeds/i);

    const shortChain = clone(buildValidDoc("A".repeat(2000)));
    const sv = new DataView(shortChain.buffer);
    sv.setUint32(512 + 2 * 4, ENDOFCHAIN, true);
    expectRejected(shortChain, /unreadable|damaged|Missing/i);

    expect(extractBuffer(buildValidDoc("Secret", { encrypted: true })).status).toBe("encrypted");
    expect(extractBuffer(buildOle2({ EncryptedPackage: new Uint8Array(32) })).status).toBe("encrypted");
    expect(extractBuffer(buildValidXls({ encrypted: true })).status).toBe("encrypted");
    expect(extractBuffer(buildValidPpt([], { encryptedStream: true })).status).toBe("encrypted");

    expect(extractBuffer(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])).status).toBe("unsupported");
    const rtfTail = new TextEncoder().encode("{\\rtf1 Hello}");
    const olePlusRtf = new Uint8Array(8 + rtfTail.length);
    olePlusRtf.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    olePlusRtf.set(rtfTail, 8);
    expectRejected(olePlusRtf, /truncated/i);

    const parsed = parseOle2(buildValidDoc("Hi").subarray(0, 100), DEFAULT_LIMITS);
    expect(parsed.ok).toBe(false);
  });

  it("handles truncated, oversized, and hostile RTF without throwing", () => {
    const truncated = extractBuffer(new TextEncoder().encode("{\\rtf1"));
    expect(truncated.ok).toBe(true);
    expect(truncated.status).toBe("partial");
    expect(truncated.reviewRequired).toBe(true);

    const hugeBin = extractBuffer(new TextEncoder().encode("{\\rtf1\\bin999999999 Hello}"));
    expect(hugeBin.format).toBe("rtf");
    expect(hugeBin.reviewRequired).toBe(true);

    const bomb = extractBuffer(new TextEncoder().encode("{\\rtf1" + "{".repeat(200) + "x"));
    expect(bomb.ok).toBe(false);
    expect(bomb.status).toBe("rejected");

    const hugeUnicode = extractBuffer(new TextEncoder().encode("{\\rtf1\\u" + "9".repeat(40) + "A}"));
    expect(hugeUnicode.ok).toBe(true);
    expect(hugeUnicode.format).toBe("rtf");
  });
});
