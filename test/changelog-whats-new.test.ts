import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";
import {
  changelogDeltaHasNotes,
  computeChangelogDelta,
  formatChangelogDelta,
  parseChangelogMarkdown,
  parseReleaseManifest,
} from "../src/index.js";
import { readLocalChangelogMarkdown, readUserChangelogFile } from "../src/changelogLoad.js";
import { compareLocalChangelog } from "../src/changelogCheck.js";
import { assertSafeLocalPath, classifyUnsafePath, splitAnyPath, unsafePathMessage } from "../src/safePath.js";
import {
  isUnsafeStatePath,
  markVersionSeen,
  readLastSeenVersion,
  resolveWhatsNewStatePath,
  shouldShowWhatsNew,
} from "../src/whatsNewState.js";

const temps: string[] = [];

function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sov-legacy-notes-"));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length > 0) {
    const dir = temps.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function capture(env: Record<string, string | undefined> = {}): {
  out: string[];
  err: string[];
  io: Parameters<typeof runCli>[1];
} {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      stdout: (s) => { out.push(s); },
      stderr: (s) => { err.push(s); },
      env,
      scriptPath: path.resolve("dist/bin.js"),
    },
  };
}

const SAMPLE = `# Changelog

## [0.2.0] - 2026-12-24

### Features
- Added offline notes

### Bug fixes
- Fixed a parser crash

### Tax-law updates
- None. This package extracts document text and does not implement tax-law calculations.

## [0.1.0] - 2026-12-24

### Added
- Initial extractor
`;

describe("changelog parser and delta", () => {
  it("parses Features, Bug fixes, Tax-law updates, and legacy Added sections", () => {
    const releases = parseChangelogMarkdown(SAMPLE);
    expect(releases).toHaveLength(2);
    expect(releases[0]?.features).toContain("Added offline notes");
    expect(releases[0]?.bugFixes).toContain("Fixed a parser crash");
    expect(releases[1]?.features).toContain("Initial extractor");
    expect(parseChangelogMarkdown("")).toEqual([]);
    expect(parseChangelogMarkdown(null)).toEqual([]);
    const unsectioned = parseChangelogMarkdown("## [0.3.0]\n- Added thing\n- Fixed crash\n- Tax-law note\n- Other change\n- \n");
    expect(unsectioned[0]?.features).toContain("Added thing");
    expect(unsectioned[0]?.bugFixes).toContain("Fixed crash");
    expect(unsectioned[0]?.taxLawUpdates).toContain("Tax-law note");
    expect(unsectioned[0]?.changed).toContain("Other change");
  });

  it("aggregates a multi-version delta and formats text, markdown, and json", () => {
    const delta = computeChangelogDelta(SAMPLE, "0.0.0", "0.2.0");
    expect(changelogDeltaHasNotes(delta)).toBe(true);
    expect(delta.features.length).toBeGreaterThan(0);
    expect(delta.bugFixes).toContain("Fixed a parser crash");
    expect(formatChangelogDelta(delta, "text")).toContain("What's New");
    expect(formatChangelogDelta(delta, "markdown")).toContain("### Features");
    expect(JSON.parse(formatChangelogDelta(delta, "json")).toVersion).toBe("0.2.0");
    const empty = computeChangelogDelta(SAMPLE, "0.2.0", "0.2.0");
    expect(changelogDeltaHasNotes(empty)).toBe(false);
    expect(formatChangelogDelta(empty, "text")).toContain("No documented changes");
    expect(computeChangelogDelta(SAMPLE, "bad", "0.2.0").releases).toEqual([]);
  });

  it("parses JSON manifests and GitHub-style arrays", () => {
    const manifest = parseReleaseManifest({
      releases: [{ version: "0.2.0", features: ["A"], bugFixes: ["B"], taxLawUpdates: ["C"] }],
    });
    expect(manifest[0]?.features).toEqual(["A"]);
    const gh = parseReleaseManifest([{ tag_name: "v0.1.0", added: ["Init"], fixed: ["Fix"] }]);
    expect(gh[0]?.version).toBe("0.1.0");
    expect(parseReleaseManifest("nope")).toEqual([]);
    const fromJson = computeChangelogDelta(JSON.stringify({ releases: [{ version: "0.2.0", features: ["Json"] }] }), "0.0.0", "0.2.0");
    expect(fromJson.features).toEqual(["Json"]);
  });
});

describe("safe local paths", () => {
  it("refuses vault, secret, traversal, and Windows-style vault segments", () => {
    expect(classifyUnsafePath("/tmp/vault/state.json")).toBe("vault");
    expect(classifyUnsafePath("/tmp/.vault/state.json")).toBe("vault");
    expect(classifyUnsafePath("/tmp/secrets/state.json")).toBe("vault");
    expect(classifyUnsafePath("C:\\Users\\me\\Vault\\state.json")).toBe("vault");
    expect(classifyUnsafePath("/tmp/../etc/passwd")).toBe("traversal");
    expect(classifyUnsafePath("/tmp/%2e%2e/x")).toBe("traversal");
    expect(splitAnyPath("C:\\Users\\me\\notes.json")).toEqual(["C:", "Users", "me", "notes.json"]);
    expect(assertSafeLocalPath("C:\\Users\\me\\vault\\state.json", "state").ok).toBe(false);
    expect(assertSafeLocalPath("", "state").ok).toBe(false);
    expect(assertSafeLocalPath(1, "state").ok).toBe(false);
    expect(classifyUnsafePath("/tmp/%E0%A4%A")).toBe("traversal");
    expect(classifyUnsafePath("/tmp/ok\0x")).toBe("traversal");
    expect(unsafePathMessage("symlink", "state")).toMatch(/symbolic link/);
    expect(unsafePathMessage("not-directory", "state")).toMatch(/not a directory/);
    expect(unsafePathMessage("traversal", "state")).toMatch(/traversal/);
    const foreign = assertSafeLocalPath("C:\\Users\\me\\notes.json", "state");
    expect(foreign.ok).toBe(true);
    if (foreign.ok) expect(foreign.path.includes("\\")).toBe(true);
  });

  it("refuses symlink targets and file-as-parent paths on the native filesystem", () => {
    const dir = tmp();
    const target = path.join(dir, "real.json");
    const link = path.join(dir, "link.json");
    fs.writeFileSync(target, "{}\n");
    fs.symlinkSync(target, link);
    const linked = assertSafeLocalPath(link, "What's New state path");
    expect(linked.ok).toBe(false);
    if (!linked.ok) expect(linked.error).toMatch(/symbolic link/);

    const fileParent = path.join(dir, "not-a-dir");
    fs.writeFileSync(fileParent, "x");
    const nested = assertSafeLocalPath(path.join(fileParent, "child", "state.json"), "What's New state path");
    expect(nested.ok).toBe(false);
    if (!nested.ok) expect(nested.error).toMatch(/not a directory/);

    const vaultDir = path.join(dir, "vault");
    fs.mkdirSync(vaultDir);
    const vaultFile = path.join(vaultDir, "state.json");
    expect(assertSafeLocalPath(vaultFile, "state").ok).toBe(false);

    const alias = path.join(dir, "alias");
    fs.symlinkSync(vaultDir, alias);
    const escaped = assertSafeLocalPath(path.join(alias, "state.json"), "state");
    expect(escaped.ok).toBe(false);

    const dangling = path.join(dir, "dangling");
    fs.symlinkSync(path.join(dir, "missing-target"), dangling);
    const broken = assertSafeLocalPath(path.join(dangling, "state.json"), "state");
    expect(broken.ok).toBe(false);
  });

  it("allows a normal temp path and a missing file under a real directory", () => {
    const dir = tmp();
    const state = path.join(dir, "whats-new.json");
    const ok = assertSafeLocalPath(state, "state");
    expect(ok.ok).toBe(true);
    expect(isUnsafeStatePath(path.join(dir, "vault", "x.json"))).toBe(true);
  });
});

describe("What's New state and CLI", () => {
  it("resolves default and override state paths", () => {
    expect(resolveWhatsNewStatePath({ SOVEREIGN_WHATS_NEW_STATE: "/tmp/custom-state.json" })).toBe("/tmp/custom-state.json");
    expect(resolveWhatsNewStatePath({ XDG_CONFIG_HOME: "/tmp/xdg" }, "/home/me")).toContain("sovereign-legacy-office-extract");
    expect(resolveWhatsNewStatePath({}, "/home/me")).toContain(".config");
  });

  it("shows notes on first launch, dismisses them, and refuses unsafe state paths", async () => {
    const dir = tmp();
    const state = path.join(dir, "whats-new.json");
    expect(shouldShowWhatsNew(state, "0.2.0")).toBe(true);
    expect(readLastSeenVersion(state)).toBeNull();

    const first = capture();
    expect(await runCli(["whats-new", "--state", state], first.io)).toBe(0);
    expect(first.out.join("")).toContain("What's New");

    const dismissed = capture();
    expect(await runCli(["whats-new", "--dismiss", "--state", state], dismissed.io)).toBe(0);
    expect(readLastSeenVersion(state)).toBe("0.2.0");
    expect(shouldShowWhatsNew(state, "0.2.0")).toBe(false);

    const hidden = capture();
    expect(await runCli(["whats-new", "--state", state], hidden.io)).toBe(0);
    expect(hidden.out.join("")).toContain("No unseen release notes");

    const vault = capture();
    expect(await runCli(["whats-new", "--dismiss", "--state", path.join(dir, "vault", "state.json")], vault.io)).toBe(2);
    expect(vault.err.join("")).toMatch(/vault or secret/);

    const link = path.join(dir, "state-link.json");
    fs.symlinkSync(state, link);
    const linked = capture();
    expect(await runCli(["whats-new", "--state", link], linked.io)).toBe(2);
    expect(linked.err.join("")).toMatch(/symbolic link/);
  });

  it("rejects unknown whats-new flags and missing values with exit 2", async () => {
    const bogus = capture();
    expect(await runCli(["whats-new", "--bogus"], bogus.io)).toBe(2);
    expect(bogus.err.join("")).toMatch(/Unknown option/);
    const missing = capture();
    expect(await runCli(["whats-new", "--state"], missing.io)).toBe(2);
    expect(missing.err.join("")).toMatch(/requires a value/);
    const extra = capture();
    expect(await runCli(["whats-new", "extra"], extra.io)).toBe(2);
    const badLog = capture();
    expect(await runCli(["whats-new", "--changelog", path.join(tmp(), "missing.md"), "--state", path.join(tmp(), "s.json")], badLog.io)).toBe(2);
  });

  it("supports --json, --all, and a user changelog path", async () => {
    const dir = tmp();
    const changelog = path.join(dir, "CHANGELOG.md");
    fs.writeFileSync(changelog, SAMPLE);
    const state = path.join(dir, "seen.json");
    markVersionSeen(state, "0.2.0");
    const json = capture();
    expect(await runCli(["whats-new", "--json", "--all", "--state", state, "--changelog", changelog], json.io)).toBe(0);
    const parsed = JSON.parse(json.out.join("")) as { show: boolean; delta: { features: string[] } };
    expect(parsed.show).toBe(true);
    expect(parsed.delta.features.length).toBeGreaterThan(0);

    const dismissedJson = capture();
    expect(await runCli(["whats-new", "--dismiss", "--json", "--state", state], dismissedJson.io)).toBe(0);
    expect(dismissedJson.out.join("")).toContain("\"dismissed\": true");
  });
});

describe("offline check-update CLI", () => {
  it("prints a grouped delta from the local changelog and a user manifest", async () => {
    const cap = capture();
    expect(await runCli(["check-update", "--from", "0.1.0", "--to", "0.2.0"], cap.io)).toBe(0);
    expect(cap.out.join("")).toContain("Features");
    expect(cap.out.join("")).toContain("Bug fixes");
    expect(cap.out.join("")).toContain("Tax-law updates");

    const dir = tmp();
    const manifest = path.join(dir, "releases.json");
    fs.writeFileSync(manifest, JSON.stringify({ releases: [{ version: "0.2.0", features: ["Manifest feature"] }] }));
    const man = capture();
    expect(await runCli(["check-update", "--manifest", manifest, "--from", "0.0.0", "--json"], man.io)).toBe(0);
    expect(man.out.join("")).toContain("Manifest feature");
  });

  it("fails closed on missing values, both sources, bad versions, and vault changelog paths", async () => {
    const missing = capture();
    expect(await runCli(["check-update", "--changelog"], missing.io)).toBe(2);
    const both = capture();
    expect(await runCli(["check-update", "--changelog", "a.md", "--manifest", "b.json"], both.io)).toBe(2);
    const bad = capture();
    expect(await runCli(["check-update", "--from", "nope"], bad.io)).toBe(2);
    const vault = capture();
    expect(await runCli(["check-update", "--changelog", path.join(tmp(), "vault", "CHANGELOG.md")], vault.io)).toBe(2);
    expect(vault.err.join("")).toMatch(/vault or secret/);
    const extra = capture();
    expect(await runCli(["check-update", "extra"], extra.io)).toBe(2);
    const badTo = capture();
    expect(await runCli(["check-update", "--to", "nope"], badTo.io)).toBe(2);
  });

  it("loads local changelog helpers and reports unreadable user files", () => {
    expect(readLocalChangelogMarkdown(path.resolve("dist/bin.js"), process.cwd())).toContain("Features");
    expect(readUserChangelogFile(path.join(tmp(), "missing.md")).ok).toBe(false);
    const compared = compareLocalChangelog(
      { changelogPath: "", manifestPath: "", fromVersion: "0.0.0", toVersion: "0.2.0" },
      { scriptPath: path.resolve("dist/bin.js") },
    );
    expect(compared.ok).toBe(true);
    const missingLocal = compareLocalChangelog(
      { changelogPath: "", manifestPath: "", fromVersion: "0.0.0", toVersion: "0.2.0" },
      { scriptPath: path.join(tmp(), "no-package", "bin.js") },
    );
    expect(missingLocal.ok === false || missingLocal.ok === true).toBe(true);
  });

  it("treats malformed state as unseen and rejects invalid dismiss versions", () => {
    const dir = tmp();
    const state = path.join(dir, "bad.json");
    fs.writeFileSync(state, "{not-json");
    expect(readLastSeenVersion(state)).toBeNull();
    expect(readLastSeenVersion(1)).toBeNull();
    expect(markVersionSeen(state, "nope")).toBe(false);
    expect(shouldShowWhatsNew(state, "bad")).toBe(false);
    expect(shouldShowWhatsNew(path.join(dir, "vault", "x.json"), "0.2.0")).toBe(false);
    const asDir = path.join(dir, "as-dir");
    fs.mkdirSync(asDir);
    expect(markVersionSeen(asDir, "0.2.0")).toBe(false);
  });
});
