import { describe, expect, it } from "vitest";
import { extractBuffer } from "../src/index.js";
import { buildOle2, buildValidDoc, buildValidPpt, buildValidXls } from "./helpers.js";

describe("OLE2 CFBF & legacy Office (.doc, .xls, .ppt)", () => {
  it("extracts compressed CP1252 and UTF-16LE .doc files cleanly", () => {
    const docCp = buildValidDoc("Quarterly audit summary\rLine two\u0007Cell B");
    const resCp = extractBuffer(docCp);
    expect(resCp.ok).toBe(true);
    expect(resCp.format).toBe("doc");
    expect(resCp.status).toBe("extracted");
    expect(resCp.reviewRequired).toBe(false);
    expect(resCp.text).toContain("Quarterly audit summary");
    expect(resCp.text).toContain("Line two\tCell B");

    const docUni = buildValidDoc("Unicode € café — report", { unicode: true, table1: true });
    const resUni = extractBuffer(docUni);
    expect(resUni.ok).toBe(true);
    expect(resUni.status).toBe("extracted");
    expect(resUni.text).toBe("Unicode € café — report");
  });

  it("flags damaged .doc piece table as partial with reviewRequired", () => {
    const damaged = buildValidDoc("Recoverable invoice payload 2026", { damagedClx: true });
    const res = extractBuffer(damaged);
    expect(res.ok).toBe(true);
    expect(res.format).toBe("doc");
    expect(res.status).toBe("partial");
    expect(res.reviewRequired).toBe(true);
    expect(res.text).toContain("Recoverable invoice payload 2026");
    expect(res.warnings.some((w) => w.includes("piece table"))).toBe(true);
  });

  it("detects encrypted .doc (fEncrypted) and encrypted OLE2 (EncryptedPackage)", () => {
    const encDoc = buildValidDoc("Secret", { encrypted: true });
    const res1 = extractBuffer(encDoc);
    expect(res1.ok).toBe(false);
    expect(res1.status).toBe("encrypted");
    expect(res1.reviewRequired).toBe(true);

    const encPkg = buildOle2({ EncryptedPackage: new Uint8Array(64), EncryptionInfo: new Uint8Array(32) });
    const res2 = extractBuffer(encPkg);
    expect(res2.ok).toBe(false);
    expect(res2.status).toBe("encrypted");
  });

  it("reads OLE2 mini-streams and rejects FAT cycles and truncated headers", () => {
    const miniDoc = buildOle2({ WordDocument: new TextEncoder().encode("Tiny") }, { useMiniStream: true });
    const resMini = extractBuffer(miniDoc);
    expect(resMini.format).toBe("doc");
    expect(resMini.status).toBe("partial");

    const cyclic = buildOle2({ WordDocument: new Uint8Array(600) }, { fatCycle: true });
    const resCycle = extractBuffer(cyclic);
    expect(resCycle.ok).toBe(false);
    expect(resCycle.status).toBe("rejected");
    expect(resCycle.warnings[0]).toMatch(/Cycle detected/i);

    const trunc = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00]);
    const resTrunc = extractBuffer(trunc);
    expect(resTrunc.ok).toBe(false);
    expect(resTrunc.status).toBe("rejected");
  });

  it("extracts BIFF8 .xls sheets, SST+CONTINUE, numbers, RK, MULRK, FORMULA, and detects FILEPASS", () => {
    const xls = buildValidXls({ continueSst: true });
    const res = extractBuffer(xls);
    expect(res.ok).toBe(true);
    expect(res.format).toBe("xls");
    expect(res.status).toBe("extracted");
    expect(res.sheets).toHaveLength(1);
    const sheet = res.sheets?.[0];
    expect(sheet?.name).toBe("Ledger");
    expect(sheet?.rows[0]).toEqual(["Account", "Quarterly Revenue"]);
    expect(sheet?.rows[1]).toEqual(["1250.5", "42"]);
    expect(sheet?.rows[2]).toEqual(["10", "20"]);
    expect(sheet?.rows[3]).toEqual(["OK"]);
    expect(sheet?.rows[4]).toEqual(["Total", "TRUE"]);

    const capped = extractBuffer(xls, { limits: { maxRowsPerSheet: 2 } });
    expect(capped.ok).toBe(true);
    expect(capped.stats.truncated).toBe(true);
    expect(capped.reviewRequired).toBe(true);

    const encXls = buildValidXls({ encrypted: true });
    const resEnc = extractBuffer(encXls);
    expect(resEnc.ok).toBe(false);
    expect(resEnc.status).toBe("encrypted");
  });

  it("extracts .ppt slides (TextCharsAtom + TextBytesAtom), detects encryption, and rejects deep nesting", () => {
    const ppt = buildValidPpt(["Board Deck Q4", "Revenue grew 28% YoY", "Next Steps"]);
    const res = extractBuffer(ppt);
    expect(res.ok).toBe(true);
    expect(res.format).toBe("ppt");
    expect(res.slides).toHaveLength(3);
    expect(res.slides?.[0]?.text).toBe("Board Deck Q4");
    expect(res.slides?.[1]?.text).toBe("Revenue grew 28% YoY");
    expect(res.text).toContain("[Slide 3]\nNext Steps");

    expect(extractBuffer(buildValidPpt([], { encryptedStream: true })).status).toBe("encrypted");
    expect(extractBuffer(buildValidPpt([], { encryptedRecord: true })).status).toBe("encrypted");

    const bomb = buildValidPpt([], { deepNesting: 40 });
    const resBomb = extractBuffer(bomb, { limits: { maxNestingDepth: 16 } });
    expect(resBomb.ok).toBe(false);
    expect(resBomb.status).toBe("rejected");
  });
});
