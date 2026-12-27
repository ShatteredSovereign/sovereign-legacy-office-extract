import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bin = path.join(root, "dist", "bin.js");
const tsc = path.join(root, "node_modules", "typescript", "bin", "tsc");

function runBin(args: readonly string[]): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [bin, ...args], {
      encoding: "utf8",
      env: { ...process.env, CI: "true" },
    });
    return { status: 0, stdout, stderr: "" };
  } catch (err: unknown) {
    const failed = err as { status?: number; stdout?: string; stderr?: string };
    return { status: failed.status ?? 1, stdout: failed.stdout ?? "", stderr: failed.stderr ?? "" };
  }
}

beforeAll(() => {
  execFileSync(process.execPath, [tsc, "-p", "tsconfig.build.json"], { cwd: root, encoding: "utf8" });
});

describe("built CLI binary via process.execPath", () => {
  it("prints help and version", () => {
    const help = runBin(["--help"]);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("whats-new");
    expect(help.stdout).toContain("Grok Build");
    expect(help.stdout).toContain("BYOK-only");
    const version = runBin(["--version"]);
    expect(version.status).toBe(0);
    expect(version.stdout.trim()).toBe("0.2.0");
  });

  it("fails closed with exit 2 for unknown flags, missing values, and invalid subcommands", () => {
    const cases: readonly (readonly string[])[] = [
      ["--bogus"],
      ["-Z"],
      ["extract", "--bogus"],
      ["extract"],
      ["extract", "file.rtf", "--max-chars"],
      ["check-update", "--bogus"],
      ["check-update", "-Z"],
      ["check-update", "--changelog"],
      ["whats-new", "--bogus"],
      ["whats-new", "--state"],
      ["update", "--bogus"],
      ["feedback", "--bug", "--title"],
      ["feedback", "--bug", "--bogus"],
      ["not-a-command"],
      ["--help", "--bogus"],
      ["--version", "-Z"],
    ];
    for (const args of cases) {
      const result = runBin(args);
      expect(result.status, args.join(" ")).toBe(2);
      expect(result.stderr.length).toBeGreaterThan(0);
    }
  });

  it("runs offline check-update and refuses a vault What's New state path", () => {
    const notes = runBin(["check-update", "--from", "0.0.0", "--to", "0.2.0"]);
    expect(notes.status).toBe(0);
    expect(notes.stdout).toContain("Features");
    expect(notes.stdout).toContain("Tax-law updates");

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sov-legacy-bin-"));
    try {
      const vaultState = path.join(dir, ".vault", "whats-new.json");
      const refused = runBin(["whats-new", "--dismiss", "--state", vaultState]);
      expect(refused.status).toBe(2);
      expect(refused.stderr).toMatch(/vault or secret/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("CLI missing values and extra positionals via runCli", () => {
  it("rejects extra extract files and missing feedback values", async () => {
    const err: string[] = [];
    const io = { stdout: () => {}, stderr: (s: string) => { err.push(s); } };
    expect(await runCli(["extract", "a.rtf", "b.rtf"], io)).toBe(2);
    expect(await runCli(["feedback", "--bug", "--summary"], io)).toBe(2);
    expect(await runCli(["feedback", "--bug", "extra"], io)).toBe(2);
    expect(err.join("")).toMatch(/Error:/);
  });
});
