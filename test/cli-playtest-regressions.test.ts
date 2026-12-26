import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { extractBuffer } from "../src/index.js";
import { runCli } from "../src/cli.js";
import { buildOdf } from "./helpers.js";

let tmpDir = "";

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "sov-legacy-play-reg-"));
});

afterAll(async () => {
  if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true });
});

function capture(): { out: string[]; err: string[]; io: { stdout: (s: string) => void; stderr: (s: string) => void } } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      stdout: (s: string) => { out.push(s); },
      stderr: (s: string) => { err.push(s); },
    },
  };
}

describe("CLI play-test P0/P1 regressions", () => {
  it("rejects prototype-chain command tokens without throwing or leaking stacks (FM-026)", async () => {
    for (const cmd of ["constructor", "__proto__", "toString", "valueOf", "hasOwnProperty"]) {
      const cap = capture();
      const code = await runCli([cmd], cap.io);
      expect(code).toBe(2);
      expect(cap.err.join("")).toMatch(/Unknown command/);
      expect(cap.err.join("")).not.toMatch(/\n\s*at\s+/);
      expect(cap.out.join("")).toBe("");
    }
  });

  it("rejects unknown flags on every CLI entry point with a non-zero exit", async () => {
    const rtfPath = path.join(tmpDir, "flags.rtf");
    await fs.writeFile(rtfPath, "{\\rtf1 Hello world}");
    const cases: ReadonlyArray<readonly [readonly string[], RegExp]> = [
      [["extract", rtfPath, "--bogus"], /unknown option for extract: --bogus/],
      [["extract", rtfPath, "-Z"], /unknown option for extract: -Z/],
      [["extract", rtfPath, "--unknown=1"], /unknown option for extract: --unknown=1/],
      [["feedback", "--bug", "--bogus"], /unknown option for feedback: --bogus/],
      [["feedback", "--feature", "-Z"], /unknown option for feedback: -Z/],
      [["feedback", "--bug", "--unknown=1"], /unknown option for feedback: --unknown=1/],
      [["check-update", "--bogus"], /Unknown option for check-update: --bogus/],
      [["check-update", "-Z"], /Unknown option for check-update: -Z/],
      [["check-update", "--unknown=1"], /Unknown option for check-update: --unknown=1/],
      [["update", "--bogus"], /Unknown option for update: --bogus/],
      [["update", "-Z"], /Unknown option for update: -Z/],
      [["update", "--unknown=1"], /Unknown option for update: --unknown=1/],
      [["--help", "--bogus"], /unknown option for --help: --bogus/],
      [["--help", "-Z"], /unknown option for --help: -Z/],
      [["-h", "--unknown=1"], /unknown option for -h: --unknown=1/],
      [["help", "--bogus"], /unknown option for help: --bogus/],
      [["--version", "--bogus"], /unknown option for --version: --bogus/],
      [["--version", "-Z"], /unknown option for --version: -Z/],
      [["-v", "--unknown=1"], /unknown option for -v: --unknown=1/],
    ];
    for (const [args, pattern] of cases) {
      const cap = capture();
      expect(await runCli(args, cap.io)).toBe(2);
      expect(cap.err.join("")).toMatch(pattern);
      expect(cap.out.join("")).toBe("");
    }
  });

  it("rejects unknown extract/feedback flags and incomplete numeric caps (FM-029)", async () => {
    const rtfPath = path.join(tmpDir, "ok.rtf");
    await fs.writeFile(rtfPath, "{\\rtf1 Hello world}");

    const unknown = capture();
    expect(await runCli(["extract", rtfPath, "--not-a-real-flag"], unknown.io)).toBe(2);
    expect(unknown.err.join("")).toMatch(/unknown option for extract/);

    const fb = capture();
    expect(await runCli(["feedback", "--bug", "--bogus"], fb.io)).toBe(2);
    expect(fb.err.join("")).toMatch(/unknown option for feedback/);

    for (const token of ["NaN", "-1", "Infinity", "0", "abc", "1.5", "10abc", "+5", "1e2"]) {
      const cap = capture();
      expect(await runCli(["extract", rtfPath, "--max-chars", token], cap.io)).toBe(2);
      expect(cap.err.join("")).toMatch(/--max-chars must be a positive integer/);
    }

    const missing = capture();
    expect(await runCli(["extract", rtfPath, "--max-chars"], missing.io)).toBe(2);
    expect(missing.err.join("")).toMatch(/--max-chars must be a positive integer/);
  });

  it("surfaces RTF maxChars truncation even when trim hides the dropped suffix (FM-007)", () => {
    const rtf = new TextEncoder().encode("{\\rtf1\\ansi Hello world\\par Second line}");
    const res = extractBuffer(rtf, { limits: { maxChars: 5 } });
    expect(res.ok).toBe(true);
    expect(res.text).toBe("Hello");
    expect(res.stats.truncated).toBe(true);
    expect(res.reviewRequired).toBe(true);
    expect(res.warnings.some((w) => w.includes("truncated"))).toBe(true);
  });

  it("flags unbalanced RTF groups as partial with reviewRequired (FM-007/FM-028)", () => {
    const unclosed = extractBuffer(new TextEncoder().encode("{\\rtf1{\\b Hello"));
    expect(unclosed.ok).toBe(true);
    expect(unclosed.status).toBe("partial");
    expect(unclosed.reviewRequired).toBe(true);
    expect(unclosed.text).toContain("Hello");
    expect(unclosed.warnings.some((w) => /unbalanced/i.test(w))).toBe(true);

    const extraClose = extractBuffer(new TextEncoder().encode("{\\rtf1 Hello}}"));
    expect(extraClose.status).toBe("partial");
    expect(extraClose.reviewRequired).toBe(true);
  });

  it("does not leak Object.prototype on ODF MIME types or inline XML tags (FM-026)", () => {
    const mimeCtor = buildOdf("constructor", "<office:document-content><text:p>MimeCtor</text:p></office:document-content>");
    const mimeRes = extractBuffer(mimeCtor);
    expect(mimeRes.ok).toBe(true);
    expect(mimeRes.format).toBe("odt");
    expect(mimeRes.text).toBe("MimeCtor");

    const tagCtor = buildOdf(
      "application/vnd.oasis.opendocument.text",
      "<office:document-content><text:p>Before<constructor/>After</text:p></office:document-content>",
    );
    const tagRes = extractBuffer(tagCtor);
    expect(tagRes.ok).toBe(true);
    expect(tagRes.text).toBe("BeforeAfter");
    expect(tagRes.text).not.toContain("function");
    expect(tagRes.text).not.toContain("native code");
  });
});
