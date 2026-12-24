import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  checkUpdate,
  decodeCp1252,
  extractBuffer,
  isNewerVersion,
} from "../src/index.js";
import { runCli } from "../src/cli.js";
import { buildOdf, buildOle2, buildZip } from "./helpers.js";

let tmpDir = "";

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "sov-legacy-extra-"));
});

afterAll(async () => {
  if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true });
});

function biffRec(opcode: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + payload.length);
  const v = new DataView(out.buffer);
  v.setUint16(0, opcode, true);
  v.setUint16(2, payload.length, true);
  out.set(payload, 4);
  return out;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

describe("Additional branch & hostile coverage", () => {
  it("covers long CP1252 chunking, checkUpdate semver & up-to-date, and CLI flags", async () => {
    const big = new Uint8Array(5000).fill(0x41);
    expect(decodeCp1252(big).length).toBe(5000);

    expect(isNewerVersion("2.0.0", "1.9.9")).toBe(true);
    expect(isNewerVersion("1.0.2", "1.0.1")).toBe(true);
    expect(isNewerVersion("invalid", "1.0.0")).toBe(true);
    expect(isNewerVersion("1.0.0", "1.0.0")).toBe(false);

    const upToDate = await checkUpdate({
      currentVersion: "0.1.0",
      fetchImpl: (async () => new Response(JSON.stringify({ version: "0.1.0" }), { status: 200 })) as typeof fetch,
    });
    expect(upToDate.status).toBe("up-to-date");

    const rtfPath = path.join(tmpDir, "cap.rtf");
    await fs.writeFile(rtfPath, "{\\rtf1 0123456789}");
    const out: string[] = [];
    const code = await runCli(["extract", rtfPath, "--max-chars=5"], { stdout: (s) => out.push(s), stderr: () => {} });
    expect(code).toBe(0);
    expect(out.join("")).toContain("01234");

    const errMissing: string[] = [];
    expect(await runCli(["extract", path.join(tmpDir, "nope.doc")], { stdout: () => {}, stderr: (s) => errMissing.push(s) })).toBe(2);
    expect(errMissing.join("")).toMatch(/Error:/);

    const fbText: string[] = [];
    expect(await runCli(["feedback", "--bug", "--title=T", "--summary=S", "--logs=L"], { stdout: (s) => fbText.push(s), stderr: () => {} })).toBe(0);
    expect(fbText.join("")).toContain("template=bug_report.yml");
  });

  it("covers XLS float/div100 RK, numeric/bool/err formulas, UTF-16LE SST, and rich-text SST", () => {
    const sstHeader = new Uint8Array(8);
    new DataView(sstHeader.buffer).setUint32(0, 1, true);
    new DataView(sstHeader.buffer).setUint32(4, 1, true);
    // 1 UTF-16LE rich-text string "Hi" with 1 rich run (4 bytes)
    const strBytes = new Uint8Array(3 + 2 + 4 + 4);
    const sv = new DataView(strBytes.buffer);
    sv.setUint16(0, 2, true);
    strBytes[2] = 0x09; // UTF-16LE + rich text
    sv.setUint16(3, 1, true); // 1 rich run
    sv.setUint16(5, 0x0048, true); // 'H'
    sv.setUint16(7, 0x0069, true); // 'i'

    const bsPayload = new Uint8Array(8 + 2);
    bsPayload[6] = 2; bsPayload[7] = 0; bsPayload[8] = 0x53; bsPayload[9] = 0x31;
    const eof = biffRec(0x000a, new Uint8Array(0));
    const bof = biffRec(0x0809, new Uint8Array(16));
    const sst = biffRec(0x00fc, concatBytes([sstHeader, strBytes]));
    const prefix = concatBytes([bof, biffRec(0x0085, bsPayload), sst, eof]);
    new DataView(bsPayload.buffer).setUint32(0, prefix.length, true);
    const globals = concatBytes([bof, biffRec(0x0085, bsPayload), sst, eof]);

    // RK float (1.0 -> IEEE754 high 32 bits 0x3FF00000) with div100 flag -> 0.01
    const rkFloat = new Uint8Array(10);
    const rv = new DataView(rkFloat.buffer);
    rv.setUint16(0, 0, true); rv.setUint16(2, 0, true); rv.setUint32(6, 0x3ff00001, true);

    // Formula numeric (123.5)
    const fNum = new Uint8Array(22);
    const fnv = new DataView(fNum.buffer);
    fnv.setUint16(0, 0, true); fnv.setUint16(2, 1, true); fnv.setFloat64(6, 123.5, true);

    // Formula boolean (FALSE)
    const fBool = new Uint8Array(22);
    const fbv = new DataView(fBool.buffer);
    fbv.setUint16(0, 1, true); fbv.setUint16(2, 0, true); fBool[6] = 1; fBool[8] = 0; fBool[12] = 0xff; fBool[13] = 0xff;

    // Formula error
    const fErr = new Uint8Array(22);
    const fev = new DataView(fErr.buffer);
    fev.setUint16(0, 1, true); fev.setUint16(2, 1, true); fErr[6] = 2; fErr[12] = 0xff; fErr[13] = 0xff;

    // BOOLERR error
    const bErr = new Uint8Array(8);
    const bev = new DataView(bErr.buffer);
    bev.setUint16(0, 2, true); bev.setUint16(2, 0, true); bErr[7] = 1;

    // LABELSST(2, 1) -> "Hi"
    const lSst = new Uint8Array(10);
    const lsv = new DataView(lSst.buffer);
    lsv.setUint16(0, 2, true); lsv.setUint16(2, 1, true); lsv.setUint32(6, 0, true);

    const sheet = concatBytes([
      bof,
      biffRec(0x027e, rkFloat),
      biffRec(0x0006, fNum),
      biffRec(0x0006, fBool),
      biffRec(0x0006, fErr),
      biffRec(0x0205, bErr),
      biffRec(0x00fd, lSst),
      eof,
    ]);
    const xls = buildOle2({ Workbook: concatBytes([globals, sheet]) });
    const res = extractBuffer(xls);
    expect(res.ok).toBe(true);
    expect(res.sheets?.[0]?.rows[0]).toEqual(["0.01", "123.5"]);
    expect(res.sheets?.[0]?.rows[1]).toEqual(["FALSE", "#ERR"]);
    expect(res.sheets?.[0]?.rows[2]).toEqual(["#ERR", "Hi"]);
  });

  it("covers ZIP corruption, uncompressed budget, and OLE2 empty/oversized streams", () => {
    expect(extractBuffer(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00])).status).toBe("rejected");
    const noEocd = new Uint8Array(32);
    noEocd.set([0x50, 0x4b, 0x03, 0x04]);
    expect(extractBuffer(noEocd).status).toBe("rejected");

    const hugeDeclared = buildZip([
      { name: "mimetype", data: new TextEncoder().encode("application/vnd.oasis.opendocument.text") },
      { name: "content.xml", data: new TextEncoder().encode("<office:document-content/>"), fakeUncompSize: 99_999_999 },
    ]);
    expect(extractBuffer(hugeDeclared, { limits: { maxUncompressedBytes: 10_000 } }).status).toBe("rejected");

    const emptyWord = buildOle2({ WordDocument: new Uint8Array(0) });
    expect(extractBuffer(emptyWord).status).toBe("partial");

    const odfNoMime = buildZip([
      { name: "content.xml", data: new TextEncoder().encode("<office:document-content><text:p>Fallback ODT</text:p></office:document-content>"), compress: true },
      { name: "META-INF/manifest.xml", data: new TextEncoder().encode("<manifest:manifest/>") },
    ]);
    const resNoMime = extractBuffer(odfNoMime);
    expect(resNoMime.ok).toBe(true);
    expect(resNoMime.format).toBe("odt");
    expect(resNoMime.text).toBe("Fallback ODT");

    const odsRowBomb = buildOdf(
      "application/vnd.oasis.opendocument.spreadsheet",
      '<office:document-content><table:table table:name="B"><table:table-row table:number-rows-repeated="2000000"><table:table-cell><text:p>x</text:p></table:table-cell></table:table-row></table:table></office:document-content>',
    );
    expect(extractBuffer(odsRowBomb).status).toBe("rejected");
  });
});

describe("refactor branch coverage", () => {
  it("covers version parsing and RTF leading-whitespace detection", () => {
    expect(isNewerVersion("invalid", "0.1.0")).toBe(true);
    expect(isNewerVersion("0.2.0", "0.1.0")).toBe(true);
    expect(isNewerVersion("0.1.1", "0.1.1")).toBe(false);
    const rtfWithWs = new TextEncoder().encode("   \t\n{\\rtf1\\ansi Hello\\~World\\_Dash\\\nLine2}");
    const res = extractBuffer(rtfWithWs);
    expect(res.ok).toBe(true);
    expect(res.text).toContain("Hello World-Dash");
  });
});
