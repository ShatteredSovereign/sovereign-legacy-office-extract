import { decodeXmlEntities } from "../src/odfXml.js";
import { describe, expect, it } from "vitest";
import {
  checkUpdate,
  decodeCp1252,
  decodeUtf16Le,
  detectHostileXmlProlog,
  extractBuffer,
  formatResultText,
  isUnsafeZipPath,
  resolveLimits,
} from "../src/index.js";
import { runCli } from "../src/cli.js";
import { buildOdf, buildOle2, buildValidDoc, buildValidPpt, buildValidXls, buildZip } from "./helpers.js";

describe("Edge cases, red-team evasions, and branch coverage", () => {
  it("handles encoding boundaries and resolveLimits fallbacks", () => {
    expect(decodeCp1252(new Uint8Array([0x80, 0x96, 0x97, 0x41]))).toBe("€\u2013\u2014A");
    expect(decodeCp1252(new Uint8Array(0))).toBe("");
    expect(decodeUtf16Le(new Uint8Array([0x41]))).toBe("");
    const lim = resolveLimits({ maxBytes: -5, maxChars: 100 });
    expect(lim.maxBytes).toBe(50 * 1024 * 1024);
    expect(lim.maxChars).toBe(100);
  });

  it("handles OLE2 invalid byte order, bad sector shift, and unknown OLE2 streams", () => {
    const badOrder = new Uint8Array(512);
    badOrder.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    expect(extractBuffer(badOrder).status).toBe("rejected");

    const badShift = new Uint8Array(512);
    badShift.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    new DataView(badShift.buffer).setUint16(28, 0xfffe, true);
    new DataView(badShift.buffer).setUint16(30, 7, true);
    expect(extractBuffer(badShift).status).toBe("rejected");

    const unknownOle = buildOle2({ CustomStream: new TextEncoder().encode("hello") });
    expect(extractBuffer(unknownOle).status).toBe("unsupported");
  });

  it("handles Word field codes, maxChars truncation, and RTF \bin skipping + symbol escapes", () => {
    const withFields = buildValidDoc("Before\u0013HYPERLINK\u0014Visible\u0015After");
    const res = extractBuffer(withFields);
    expect(res.ok).toBe(true);
    expect(res.text).toBe("BeforeVisibleAfter");

    const truncDoc = extractBuffer(buildValidDoc("0123456789ABCDEF"), { limits: { maxChars: 6 } });
    expect(truncDoc.stats.truncated).toBe(true);
    expect(truncDoc.text).toBe("012345");

    const rtf = "{\\rtf1 \\bin4 XXXXHello\\~World\\_end\\\\\\{\\}\\emdash\\par}";
    const rtfRes = extractBuffer(new TextEncoder().encode(rtf));
    expect(rtfRes.ok).toBe(true);
    expect(rtfRes.text).toContain("Hello World-end\\{}—");
  });

  it("handles ZIP path-traversal variants, entry caps, encrypted ZIP entries, and non-ODF ZIPs", () => {
    expect(isUnsafeZipPath("/etc/passwd")).toBe(true);
    expect(isUnsafeZipPath("C:\\Windows\\win.ini")).toBe(true);
    expect(isUnsafeZipPath("a/../../b")).toBe(true);
    expect(isUnsafeZipPath("safe/content.xml")).toBe(false);

    const encZip = buildZip([
      { name: "mimetype", data: new TextEncoder().encode("application/vnd.oasis.opendocument.text") },
      { name: "content.xml", data: new TextEncoder().encode("<office:document-content/>"), encrypted: true },
    ]);
    expect(extractBuffer(encZip).status).toBe("rejected");

    const tooMany = buildZip([
      { name: "a.txt", data: new Uint8Array(1) },
      { name: "b.txt", data: new Uint8Array(1) },
      { name: "c.txt", data: new Uint8Array(1) },
    ]);
    expect(extractBuffer(tooMany, { limits: { maxEntries: 2 } }).status).toBe("rejected");

    const plainZip = buildZip([{ name: "readme.txt", data: new TextEncoder().encode("hi") }]);
    expect(extractBuffer(plainZip).status).toBe("unsupported");
  });

  it("handles XML CDATA, comments, numeric entities, deep XML nesting, and ODS repeat clamping", () => {
    expect(detectHostileXmlProlog("<!ENTITY a 'b'>")).toMatch(/ENTITY/);
    const odt = buildOdf(
      "application/vnd.oasis.opendocument.text",
      '<?xml version="1.0"?><!-- comment --><office:document-content><text:p><![CDATA[<raw>]]> &#65; &#x42; &lt;&gt;&quot;&apos;</text:p></office:document-content>',
    );
    const res = extractBuffer(odt);
    expect(res.ok).toBe(true);
    expect(res.text).toBe("<raw> A B <>\"'");

    const deepXml = buildOdf(
      "application/vnd.oasis.opendocument.text",
      "<a>".repeat(40) + "<text:p>hi</text:p>" + "</a>".repeat(40),
    );
    expect(extractBuffer(deepXml, { limits: { maxNestingDepth: 16 } }).status).toBe("rejected");

    const clampedOds = buildOdf(
      "application/vnd.oasis.opendocument.spreadsheet",
      '<office:document-content><table:table table:name="S1"><table:table-row table:number-rows-repeated="50"><table:table-cell table:number-columns-repeated="50"><text:p>V</text:p></table:table-cell></table:table-row></table:table></office:document-content>',
    );
    const clampedRes = extractBuffer(clampedOds, { limits: { maxRepeatedCells: 5 } });
    expect(clampedRes.ok).toBe(true);
    expect(clampedRes.reviewRequired).toBe(true);
    expect(clampedRes.sheets?.[0]?.truncated).toBe(true);
  });

  it("formats text output and handles CLI error arguments and check-update HTTP errors", async () => {
    const xlsRes = extractBuffer(buildValidXls());
    const formattedXls = formatResultText(xlsRes);
    expect(formattedXls).toContain("Format: xls");
    expect(formattedXls).toContain("Sheets: 1");

    const pptRes = extractBuffer(buildValidPpt(["Only Slide"]));
    expect(formatResultText(pptRes)).toContain("Slides: 1");

    const errs: string[] = [];
    expect(await runCli(["unknown-cmd"], { stdout: () => {}, stderr: (s) => errs.push(s) })).toBe(2);
    expect(await runCli(["extract"], { stdout: () => {}, stderr: (s) => errs.push(s) })).toBe(2);
    expect(await runCli(["extract", "x.rtf", "--max-chars", "0"], { stdout: () => {}, stderr: (s) => errs.push(s) })).toBe(2);
    expect(await runCli(["feedback"], { stdout: () => {}, stderr: (s) => errs.push(s) })).toBe(2);
    expect(errs.length).toBeGreaterThanOrEqual(4);

    const http500 = await checkUpdate({
      fetchImpl: (async () => new Response("err", { status: 500 })) as typeof fetch,
    });
    expect(http500.status).toBe("error");
    const badJson = await checkUpdate({
      fetchImpl: (async () => new Response(JSON.stringify({}), { status: 200 })) as typeof fetch,
    });
    expect(badJson.status).toBe("error");
  });
});

describe("failure-mode hardening regressions", () => {
  it("does not leak Object.prototype properties for RTF control words like \\constructor or \\toString", () => {
    const rtf = Buffer.from("{\\rtf1\\ansi \\constructor \\toString \\valueOf Hello}", "ascii");
    const res = extractBuffer(rtf);
    expect(res.ok).toBe(true);
    expect(res.text).toBe("Hello");
    expect(res.text).not.toContain("function");
  });

  it("does not leak Object.prototype entities or lone UTF-16 surrogates in ODF XML", () => {
    expect(decodeXmlEntities("&constructor; &toString; &#xD800; &amp;")).toBe("&constructor; &toString; &#xD800; &");
  });
});
