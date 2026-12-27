import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bin = path.resolve(__dirname, "..", "dist", "bin.js");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sov-legacy-smoke-"));
try {
  const sample = path.join(tmp, "sample.rtf");
  fs.writeFileSync(sample, "{\\rtf1\\ansi Smoke test \\'80100\\par OK}");
  const out = execFileSync(process.execPath, [bin, "extract", sample, "--json"], { encoding: "utf8" });
  const parsed = JSON.parse(out);
  if (!parsed.ok || parsed.format !== "rtf" || !parsed.text.includes("Smoke test €100")) {
    throw new Error("Unexpected smoke extract output: " + out);
  }
  const fb = execFileSync(process.execPath, [bin, "feedback", "--bug", "--summary", "token=secret123 /home/bob/x.doc", "--json"], { encoding: "utf8" });
  if (fb.includes("secret123") || fb.includes("/home/bob")) {
    throw new Error("Feedback redaction failed in smoke test");
  }
  const notes = execFileSync(process.execPath, [bin, "check-update", "--from", "0.0.0", "--to", "0.2.0"], { encoding: "utf8" });
  if (!notes.includes("Features") || !notes.includes("Tax-law updates")) {
    throw new Error("Offline check-update smoke failed: " + notes);
  }
  try {
    execFileSync(process.execPath, [bin, "check-update", "--bogus"], { encoding: "utf8" });
    throw new Error("Unknown flag should have failed");
  } catch (err) {
    const status = err && typeof err === "object" && "status" in err ? err.status : undefined;
    if (status !== 2) throw new Error("Unknown flag must exit 2");
  }
  console.log("Smoke test passed:", parsed.format, parsed.status, parsed.stats.charsExtracted, "chars");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
