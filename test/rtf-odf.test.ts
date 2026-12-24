import { describe, expect, it } from "vitest";
import { extractBuffer } from "../src/index.js";
import { buildOdf, buildZip } from "./helpers.js";

describe("RTF & OpenDocument (.odt, .ods, .odp) extraction and hostile guards", () => {
  it("extracts RTF with Unicode escapes, CP1252 hex, paragraphs, and skips metadata/binary destinations", () => {
    const rtf = [
      "{\\rtf1\\ansi\\deff0",
      "{\\fonttbl{\\f0 Arial;}}",
      "{\\colortbl;\\red0\\green0\\blue0;}",
      "{\\*\\generator SecretApp 1.0}",
      "{\\pict 01020304AABBCCDD}",
      "Invoice \\'801,250\\tab\\uc1\\u8212?Paid\\par ",
      "Second line\\line Third line}",
    ].join("");
    const res = extractBuffer(new TextEncoder().encode(rtf));
    expect(res.ok).toBe(true);
    expect(res.format).toBe("rtf");
    expect(res.status).toBe("extracted");
    expect(res.text).toContain("Invoice €1,250\t—Paid");
    expect(res.text).toContain("Second line");
    expect(res.text).not.toContain("Arial");
    expect(res.text).not.toContain("SecretApp");
    expect(res.text).not.toContain("AABBCCDD");
  });

  it("rejects RTF brace-nesting bombs immediately", () => {
    const bomb = "{\\rtf1" + "{".repeat(300) + "boom" + "}".repeat(300) + "}";
    const res = extractBuffer(new TextEncoder().encode(bomb), { limits: { maxNestingDepth: 64 } });
    expect(res.ok).toBe(false);
    expect(res.format).toBe("rtf");
    expect(res.status).toBe("rejected");
    expect(res.reviewRequired).toBe(true);
  });

  it("extracts .odt, .ods, and .odp cleanly", () => {
    const odt = buildOdf(
      "application/vnd.oasis.opendocument.text",
      '<?xml version="1.0"?><office:document-content><office:body><office:text><text:h>Audit &amp; Tax</text:h><text:p>Line 1<text:tab/>Col 2<text:line-break/>Line 2<text:s text:c="2"/>End</text:p></office:text></office:body></office:document-content>',
    );
    const resOdt = extractBuffer(odt);
    expect(resOdt.ok).toBe(true);
    expect(resOdt.format).toBe("odt");
    expect(resOdt.text).toBe("Audit & Tax\nLine 1\tCol 2\nLine 2  End");

    const ods = buildOdf(
      "application/vnd.oasis.opendocument.spreadsheet",
      '<?xml version="1.0"?><office:document-content><office:body><office:spreadsheet><table:table table:name="P&amp;L"><table:table-row><table:table-cell><text:p>Item</text:p></table:table-cell><table:table-cell><text:p>Amount</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell><text:p>Rent</text:p></table:table-cell><table:table-cell table:number-columns-repeated="2"><text:p>3000</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>',
    );
    const resOds = extractBuffer(ods);
    expect(resOds.ok).toBe(true);
    expect(resOds.format).toBe("ods");
    expect(resOds.sheets?.[0]?.name).toBe("P&L");
    expect(resOds.sheets?.[0]?.rows[1]).toEqual(["Rent", "3000", "3000"]);

    const odp = buildOdf(
      "application/vnd.oasis.opendocument.presentation",
      '<?xml version="1.0"?><office:document-content><office:body><office:presentation><draw:page draw:name="s1"><text:p>Intro</text:p></draw:page><draw:page draw:name="s2"><text:p>Summary</text:p></draw:page></office:presentation></office:body></office:document-content>',
    );
    const resOdp = extractBuffer(odp);
    expect(resOdp.ok).toBe(true);
    expect(resOdp.format).toBe("odp");
    expect(resOdp.slides).toHaveLength(2);
    expect(resOdp.slides?.[1]?.text).toBe("Summary");
  });

  it("rejects ODS billion-cell bombs, ODF zip bombs, path traversal, XXE/entity bombs, and detects encrypted ODF", () => {
    const odsBomb = buildOdf(
      "application/vnd.oasis.opendocument.spreadsheet",
      '<office:document-content><table:table table:name="Bomb"><table:table-row><table:table-cell table:number-columns-repeated="1000000000"><text:p>X</text:p></table:table-cell></table:table-row></table:table></office:document-content>',
    );
    const resOdsBomb = extractBuffer(odsBomb);
    expect(resOdsBomb.ok).toBe(false);
    expect(resOdsBomb.status).toBe("rejected");
    expect(resOdsBomb.warnings[0]).toMatch(/billion-cell bomb/i);

    const xxe = buildOdf(
      "application/vnd.oasis.opendocument.text",
      '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><office:document-content><text:p>&xxe;</text:p></office:document-content>',
    );
    const resXxe = extractBuffer(xxe);
    expect(resXxe.ok).toBe(false);
    expect(resXxe.status).toBe("rejected");
    expect(resXxe.warnings[0]).toMatch(/DOCTYPE|ENTITY/i);

    const zipBomb = buildZip([
      { name: "mimetype", data: new TextEncoder().encode("application/vnd.oasis.opendocument.text") },
      { name: "content.xml", data: new Uint8Array(500_000).fill(0x41), compress: true },
    ]);
    const resZipBomb = extractBuffer(zipBomb, { limits: { maxCompressionRatio: 20 } });
    expect(resZipBomb.ok).toBe(false);
    expect(resZipBomb.status).toBe("rejected");
    expect(resZipBomb.warnings[0]).toMatch(/compression ratio/i);

    const traversal = buildZip([
      { name: "../etc/passwd", data: new TextEncoder().encode("root:x:0:0") },
    ]);
    const resTrav = extractBuffer(traversal);
    expect(resTrav.ok).toBe(false);
    expect(resTrav.status).toBe("rejected");
    expect(resTrav.warnings[0]).toMatch(/path traversal/i);

    const encOdf = buildOdf(
      "application/vnd.oasis.opendocument.text",
      "<office:document-content/>",
      '<manifest:manifest><manifest:file-entry><manifest:encryption-data/></manifest:file-entry></manifest:manifest>',
    );
    expect(extractBuffer(encOdf).status).toBe("encrypted");
  });
});
