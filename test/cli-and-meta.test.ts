import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildFeedbackUrl,
  checkUpdate,
  extractBuffer,
  extractFile,
  isNewerVersion,
  PACKAGE_VERSION,
  redactText,
} from "../src/index.js";
import { runCli } from "../src/cli.js";
import { buildZip } from "./helpers.js";

let tmpDir = "";

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "sov-legacy-test-"));
});

afterAll(async () => {
  if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true });
});

describe("CLI, cross-hints, symlink safety, check-update, and redacted feedback", () => {
  it("emits neutral stderr cross-hints ONLY on unsupported mismatch paths, never stdout/JSON or happy paths", async () => {
    const rtfPath = path.join(tmpDir, "ok.rtf");
    await fs.writeFile(rtfPath, "{\\rtf1 Hello world}");
    const okOut: string[] = [];
    const okErr: string[] = [];
    const okCode = await runCli(["extract", rtfPath, "--json"], {
      stdout: (s) => okOut.push(s),
      stderr: (s) => okErr.push(s),
    });
    expect(okCode).toBe(0);
    expect(okErr).toHaveLength(0);
    expect(JSON.parse(okOut.join("")).text).toBe("Hello world");

    // Disguised OOXML (.docx renamed to .doc) -> sovereign-ooxml-text-extract in stderr only
    const fakeDocx = buildZip([
      { name: "[Content_Types].xml", data: new TextEncoder().encode("<Types/>") },
      { name: "word/document.xml", data: new TextEncoder().encode("<w:document/>") },
    ]);
    const docxPath = path.join(tmpDir, "disguised.doc");
    await fs.writeFile(docxPath, fakeDocx);
    const oxOut: string[] = [];
    const oxErr: string[] = [];
    const oxCode = await runCli(["extract", docxPath, "--json"], {
      stdout: (s) => oxOut.push(s),
      stderr: (s) => oxErr.push(s),
    });
    expect(oxCode).toBe(1);
    expect(oxOut.join("")).not.toContain("sovereign-ooxml-text-extract");
    expect(oxErr.join("")).toContain("sovereign-ooxml-text-extract");

    // Disguised PDF -> sovereign-pdf-extract in stderr only
    const pdfPath = path.join(tmpDir, "disguised.rtf");
    await fs.writeFile(pdfPath, "%PDF-1.7\n%EOF");
    const pdfOut: string[] = [];
    const pdfErr: string[] = [];
    const pdfCode = await runCli(["extract", pdfPath], {
      stdout: (s) => pdfOut.push(s),
      stderr: (s) => pdfErr.push(s),
    });
    expect(pdfCode).toBe(1);
    expect(pdfOut.join("")).not.toContain("sovereign-pdf-extract");
    expect(pdfErr.join("")).toContain("sovereign-pdf-extract");

    // Unknown binary -> sovereign-file-intake in stderr only
    const binPath = path.join(tmpDir, "mystery.bin");
    await fs.writeFile(binPath, new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01]));
    const binErr: string[] = [];
    await runCli(["extract", binPath], { stdout: () => {}, stderr: (s) => binErr.push(s) });
    expect(binErr.join("")).toContain("sovereign-file-intake");
  });

  it("rejects symlinks, directories, oversized files, and empty buffers", async () => {
    const target = path.join(tmpDir, "target.rtf");
    const link = path.join(tmpDir, "link.rtf");
    await fs.writeFile(target, "{\\rtf1 Target}");
    await fs.symlink(target, link);

    const symRes = await extractFile(link);
    expect(symRes.ok).toBe(false);
    expect(symRes.status).toBe("rejected");

    const dirRes = await extractFile(tmpDir);
    expect(dirRes.ok).toBe(false);
    expect(dirRes.status).toBe("rejected");

    const sizeRes = await extractFile(target, { limits: { maxBytes: 4 } });
    expect(sizeRes.ok).toBe(false);
    expect(sizeRes.status).toBe("rejected");

    expect(extractBuffer(new Uint8Array(0)).status).toBe("unsupported");
  });

  it("keeps --help Star/Feedback links strictly interactive (silent in CI/pipe)", async () => {
    const ttyOut: string[] = [];
    await runCli(["--help"], { stdout: (s) => ttyOut.push(s), stderr: () => {}, isTTY: true, env: {} });
    expect(ttyOut.join("")).toContain("Star on GitHub:");

    const ciOut: string[] = [];
    await runCli(["--help"], { stdout: (s) => ciOut.push(s), stderr: () => {}, isTTY: true, env: { CI: "true" } });
    expect(ciOut.join("")).not.toContain("Star on GitHub:");

    const verOut: string[] = [];
    expect(await runCli(["--version"], { stdout: (s) => verOut.push(s), stderr: () => {} })).toBe(0);
    expect(verOut.join("").trim()).toBe("0.2.0");
  });

  it("keeps PACKAGE_VERSION in sync with package.json", async () => {
    const pkg = JSON.parse(await fs.readFile(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    expect(PACKAGE_VERSION).toBe(pkg.version);
  });

  it("redacts secrets and local home paths in feedback URLs matching issue templates", async () => {
    const dirty = "token=abc12345 " + ["ghp", "1234567890abcdefghij123456"].join("_") + " npm_abcdefghijklmnopqrstuvwxyz1234 Bearer secretValue12345 https://alice:s3cr3t@example.com /home/tyler/docs/a.doc C:\\Users\\Tyler\\b.xls";
    const clean = redactText(dirty);
    expect(clean).not.toContain("abc12345");
    expect(clean).not.toContain("ghp_");
    expect(clean).not.toContain("npm_");
    expect(clean).not.toContain("s3cr3t");
    expect(clean).not.toContain("/home/tyler");
    expect(clean).not.toContain("C:\\Users\\Tyler");

    const bugUrl = buildFeedbackUrl({ type: "bug", title: "Crash", summary: dirty, logs: dirty });
    expect(bugUrl).toContain("template=bug_report.yml");
    expect(bugUrl).toContain("what-happened=");
    expect(bugUrl).toContain("version=");
    expect(bugUrl).toContain("node=");
    expect(bugUrl).toContain("os=");

    const featOut: string[] = [];
    const code = await runCli(["feedback", "--feature", "--title", "Add flag", "--summary", dirty, "--json"], {
      stdout: (s) => featOut.push(s),
      stderr: () => {},
    });
    expect(code).toBe(0);
    const parsed = JSON.parse(featOut.join("")) as { url: string };
    expect(parsed.url).toContain("template=feature_request.yml");
    expect(parsed.url).toContain("proposal=");
  });

  it("handles check-update statuses cleanly without automatic network calls", async () => {
    expect(isNewerVersion("0.2.0", "0.1.0")).toBe(true);
    expect(isNewerVersion("0.1.0", "0.1.0")).toBe(false);

    const up = await checkUpdate({
      currentVersion: "0.1.0",
      fetchImpl: (async () => new Response(JSON.stringify({ version: "0.2.0" }), { status: 200 })) as typeof fetch,
    });
    expect(up.status).toBe("update-available");

    const notPub = await checkUpdate({
      currentVersion: "0.1.0",
      fetchImpl: (async () => new Response("", { status: 404 })) as typeof fetch,
    });
    expect(notPub.status).toBe("not-published");

    const errRes = await checkUpdate({
      currentVersion: "0.1.0",
      fetchImpl: (async () => { throw new Error("offline"); }) as typeof fetch,
    });
    expect(errRes.status).toBe("error");
  });
});
