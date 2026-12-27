import { describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";
import {
  applyUpdate,
  classifyInstallPath,
  detectInstallMode,
  detectLocalPackageManager,
  isGlobalInstall,
  runPackageManager,
  spawnTarget,
  upgradeCommandFor,
} from "../src/selfUpdate.js";
import type { CommandRunner } from "../src/selfUpdate.js";
import {
  BUILD_AGE_HINT_DAYS,
  buildAgeDays,
  buildAgeHintLine,
  isAgeHintSuppressed,
  parseIsoDateUtc,
  TOOL_RELEASE_DATE,
} from "../src/updateNotice.js";

const identity = (p: string): string => p;
const noFiles = (): boolean => false;

function mockRegistryFetch(version: string, status = 200): typeof fetch {
  return (async () =>
    ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => ({ version }),
    }) as unknown as Response) as typeof fetch;
}

describe("offline build-age hint (zero telemetry)", () => {
  it("parses valid UTC ISO dates and rejects malformed or impossible calendar dates", () => {
    expect(parseIsoDateUtc(TOOL_RELEASE_DATE)).not.toBeNull();
    expect(parseIsoDateUtc("2026-02-28")).toBe(Date.UTC(2026, 1, 28));
    expect(parseIsoDateUtc("2026-02-30")).toBeNull();
    expect(parseIsoDateUtc("2026-13-01")).toBeNull();
    expect(parseIsoDateUtc("2026/12/24")).toBeNull();
    expect(parseIsoDateUtc("")).toBeNull();
    expect(buildAgeDays("bad-date", new Date())).toBeNull();
    expect(buildAgeDays("2026-12-24", new Date(Number.NaN))).toBeNull();
  });

  it("stays silent up to 90 days and emits one line at 91 days on interactive stderr", () => {
    const base = {
      toolName: "sovereign-legacy-office-extract",
      version: "0.2.0",
      releaseDate: "2026-01-01",
      isStderrTty: true,
      argv: [] as string[],
      env: {},
    };
    const at90 = new Date(Date.UTC(2026, 0, 1) + BUILD_AGE_HINT_DAYS * 86_400_000);
    const at91 = new Date(Date.UTC(2026, 0, 1) + (BUILD_AGE_HINT_DAYS + 1) * 86_400_000);
    expect(buildAgeHintLine({ ...base, now: at90 })).toBeNull();
    const line = buildAgeHintLine({ ...base, now: at91 });
    expect(line).toContain("sovereign-legacy-office-extract 0.2.0");
    expect(line).toContain("sovereign-legacy-office-extract check-update");
    expect(line?.includes("\n")).toBe(false);
  });

  it("suppresses the hint on non-TTY, CI, --json, --format=json, --quiet, and NO_UPDATE_NOTIFIER", () => {
    const base = { isStderrTty: true, argv: [] as string[], env: {} as Record<string, string | undefined> };
    expect(isAgeHintSuppressed(base)).toBe(false);
    expect(isAgeHintSuppressed({ ...base, isStderrTty: false })).toBe(true);
    expect(isAgeHintSuppressed({ ...base, env: { CI: "true" } })).toBe(true);
    expect(isAgeHintSuppressed({ ...base, env: { CI: "0" } })).toBe(false);
    expect(isAgeHintSuppressed({ ...base, env: { CI: "false" } })).toBe(false);
    expect(isAgeHintSuppressed({ ...base, env: { NO_UPDATE_NOTIFIER: "1" } })).toBe(true);
    expect(isAgeHintSuppressed({ ...base, env: { NO_UPDATE_NOTIFIER: "false" } })).toBe(false);
    expect(isAgeHintSuppressed({ ...base, argv: ["--json"] })).toBe(true);
    expect(isAgeHintSuppressed({ ...base, argv: ["--format=json"] })).toBe(true);
    expect(isAgeHintSuppressed({ ...base, argv: ["--quiet"] })).toBe(true);
  });
});

describe("install-mode detection and self-update", () => {
  it.each([
    ["/home/u/.npm/_npx/abc/node_modules/sovereign-legacy-office-extract/dist/bin.js", "npx"],
    ["/home/u/.pnpm-global/5/node_modules/sovereign-legacy-office-extract/dist/bin.js", "global-pnpm"],
    ["/home/u/Library/pnpm/global/5/node_modules/sovereign-legacy-office-extract/dist/bin.js", "global-pnpm"],
    ["/home/u/.config/yarn/global/node_modules/sovereign-legacy-office-extract/dist/bin.js", "global-yarn"],
    ["C:\\Users\\u\\AppData\\Local\\Yarn\\Data\\global\\node_modules\\sovereign-legacy-office-extract\\dist\\bin.js", "global-yarn"],
    ["/home/u/.bun/install/global/node_modules/sovereign-legacy-office-extract/dist/bin.js", "global-bun"],
  ] as const)("classifies %s as %s", (p, mode) => {
    expect(classifyInstallPath(p.replace(/\\/g, "/").toLowerCase())).toBe(mode);
    expect(detectInstallMode({ scriptPath: p, env: {}, realpath: identity, exists: noFiles })).toBe(mode);
  });

  it("classifies npm global installs, env prefixes, local node_modules, source checkouts, and unknown paths", () => {
    expect(detectInstallMode({ scriptPath: undefined, env: {} })).toBe("unknown");
    expect(
      detectInstallMode({
        scriptPath: "/usr/local/lib/node_modules/sovereign-legacy-office-extract/dist/bin.js",
        env: {},
        realpath: identity,
        exists: noFiles,
      }),
    ).toBe("global-npm");
    const winGlobal = "C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\sovereign-legacy-office-extract\\dist\\bin.js";
    expect(
      detectInstallMode({
        scriptPath: winGlobal,
        env: {},
        realpath: identity,
        exists: (p) => !p.toLowerCase().includes("\\npm\\package.json"),
      }),
    ).toBe("global-npm");
    expect(
      detectInstallMode({
        scriptPath: "/opt/custom/lib/node_modules/sovereign-legacy-office-extract/dist/bin.js",
        env: { npm_config_prefix: "/opt/custom" },
        realpath: identity,
        exists: noFiles,
      }),
    ).toBe("global-npm");
    expect(
      detectInstallMode({
        scriptPath: "/opt/custom/code/app/node_modules/sovereign-legacy-office-extract/dist/bin.js",
        env: { npm_config_prefix: "/opt/custom" },
        realpath: identity,
        exists: (p) => p === "/opt/custom/code/app/package.json",
      }),
    ).toBe("local");
    expect(
      detectInstallMode({
        scriptPath: "/workspace/repo/dist/bin.js",
        env: {},
        realpath: identity,
        exists: (p) => p === "/workspace/repo/package.json",
      }),
    ).toBe("local");
    expect(
      detectInstallMode({
        scriptPath: "/tmp/orphan/bin.js",
        env: {},
        realpath: () => {
          throw new Error("ENOENT");
        },
        exists: noFiles,
      }),
    ).toBe("unknown");
  });

  it("detects local package manager from lockfiles on POSIX and Windows paths", () => {
    expect(detectLocalPackageManager(undefined, noFiles)).toBe("npm");
    expect(
      detectLocalPackageManager(
        "/app/node_modules/sovereign-legacy-office-extract/dist/bin.js",
        (p) => p === "/app/package.json" || p === "/app/pnpm-lock.yaml",
      ),
    ).toBe("pnpm");
    expect(
      detectLocalPackageManager(
        "/app/node_modules/sovereign-legacy-office-extract/dist/bin.js",
        (p) => p === "/app/package.json" || p === "/app/yarn.lock",
      ),
    ).toBe("yarn");
    expect(
      detectLocalPackageManager(
        "C:\\work\\app\\node_modules\\sovereign-legacy-office-extract\\dist\\bin.js",
        (p) => p === "C:\\work\\app\\package.json" || p === "C:\\work\\app\\bun.lock",
      ),
    ).toBe("bun");
    expect(detectLocalPackageManager("/app/dist/bin.js", noFiles)).toBe("npm");
  });

  it("computes upgrade commands, spawn targets, and never mutates local/npx/unknown installs", () => {
    expect(isGlobalInstall("global-npm")).toBe(true);
    expect(isGlobalInstall("local")).toBe(false);
    expect(upgradeCommandFor("npx", "sovereign-legacy-office-extract", "pnpm").command).toBe("npx sovereign-legacy-office-extract@latest");
    expect(upgradeCommandFor("local", "sovereign-legacy-office-extract", "pnpm").command).toBe("pnpm add -D sovereign-legacy-office-extract@latest");
    expect(upgradeCommandFor("global-yarn", "sovereign-legacy-office-extract", "npm").command).toBe("yarn global add sovereign-legacy-office-extract@latest");

    expect(spawnTarget("npm", ["install", "-g", "sovereign-legacy-office-extract@latest"], "linux")).toEqual({
      file: "npm",
      args: ["install", "-g", "sovereign-legacy-office-extract@latest"],
    });
    expect(spawnTarget("npm", ["install", "-g", "sovereign-legacy-office-extract@latest"], "win32")).toEqual({
      file: "cmd.exe",
      args: ["/d", "/s", "/c", "npm.cmd", "install", "-g", "sovereign-legacy-office-extract@latest"],
    });

    let calls = 0;
    const runner: CommandRunner = () => {
      calls += 1;
      return { status: 0, stdout: "ok", stderr: "" };
    };
    const localRes = applyUpdate({
      packageName: "sovereign-legacy-office-extract",
      installMode: "local",
      localManager: "npm",
      dryRun: false,
      runner,
    });
    expect(localRes.applied).toBe(false);
    expect(calls).toBe(0);

    const dryRes = applyUpdate({
      packageName: "sovereign-legacy-office-extract",
      installMode: "global-npm",
      localManager: "npm",
      dryRun: true,
      runner,
    });
    expect(dryRes.applied).toBe(false);
    expect(dryRes.dryRun).toBe(true);
    expect(calls).toBe(0);

    const okRes = applyUpdate({
      packageName: "sovereign-legacy-office-extract",
      installMode: "global-npm",
      localManager: "npm",
      dryRun: false,
      runner,
    });
    expect(okRes.applied).toBe(true);
    expect(calls).toBe(1);

    const failRes = applyUpdate({
      packageName: "sovereign-legacy-office-extract",
      installMode: "global-npm",
      localManager: "npm",
      dryRun: false,
      runner: () => ({ status: 1, stdout: "", stderr: "EACCES" }),
    });
    expect(failRes.applied).toBe(false);
    expect(failRes.error).toContain("EACCES");
  });

  it("runs runPackageManager directly with shell: false and covers all package managers", () => {
    const ok = runPackageManager(process.execPath, ["-e", "process.stdout.write('ok')"]);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toBe("ok");

    const fail = runPackageManager(process.execPath, ["-e", "process.stderr.write('boom'); process.exit(2)"]);
    expect(fail.status).toBe(2);
    expect(fail.stderr).toContain("boom");

    expect(upgradeCommandFor("global-pnpm", "pkg", "npm").command).toBe("pnpm add -g pkg@latest");
    expect(upgradeCommandFor("global-bun", "pkg", "npm").command).toBe("bun add -g pkg@latest");
    expect(upgradeCommandFor("local", "pkg", "yarn").command).toBe("yarn add -D pkg@latest");
    expect(upgradeCommandFor("local", "pkg", "bun").command).toBe("bun add -d pkg@latest");
    expect(upgradeCommandFor("unknown", "pkg", "npm").command).toBe("npm install -D pkg@latest");
  });
});

describe("CLI check-update and update subcommands", () => {
  function makeIo(extra: {
    fetchImpl?: typeof fetch;
    scriptPath?: string;
    commandRunner?: CommandRunner;
  }): { io: Parameters<typeof runCli>[1]; out: string[]; err: string[] } {
    const out: string[] = [];
    const err: string[] = [];
    return {
      out,
      err,
      io: {
        stdout: (t: string) => { out.push(t); },
        stderr: (t: string) => { err.push(t); },
        isTTY: false,
        env: {},
        ...extra,
      },
    };
  }

  it("rejects unknown flags on offline check-update and update", async () => {
    const r1 = makeIo({});
    expect(await runCli(["check-update", "--bogus"], r1.io)).toBe(2);
    expect(r1.err.join("")).toContain("Unknown option");

    const r2 = makeIo({});
    expect(await runCli(["check-update", "--apply"], r2.io)).toBe(2);
    expect(r2.err.join("")).toContain("Unknown option");

    const r3 = makeIo({});
    expect(await runCli(["update", "--apply"], r3.io)).toBe(2);
    expect(r3.err.join("")).toContain("Unknown option");
  });

  it("supports update --dry-run, update --json on global and local installs, and failure paths", async () => {
    const calls: Array<{ file: string; args: readonly string[] }> = [];
    const runner: CommandRunner = (file, args) => {
      calls.push({ file, args });
      return { status: 0, stdout: "updated", stderr: "" };
    };

    const dry = makeIo({
      fetchImpl: mockRegistryFetch("9.9.9"),
      scriptPath: "/usr/local/lib/node_modules/sovereign-legacy-office-extract/dist/bin.js",
      commandRunner: runner,
    });
    expect(await runCli(["update", "--dry-run"], dry.io)).toBe(0);
    expect(dry.out.join("")).toContain("Dry run: would run: npm install -g sovereign-legacy-office-extract@latest");
    expect(calls.length).toBe(0);

    const applied = makeIo({
      fetchImpl: mockRegistryFetch("9.9.9"),
      scriptPath: "/usr/local/lib/node_modules/sovereign-legacy-office-extract/dist/bin.js",
      commandRunner: runner,
    });
    expect(await runCli(["update", "--json"], applied.io)).toBe(0);
    const parsed = JSON.parse(applied.out.join("")) as { update?: { applied: boolean; installMode: string } };
    expect(parsed.update?.applied).toBe(true);
    expect(parsed.update?.installMode).toBe("global-npm");
    expect(calls.length).toBe(1);

    const local = makeIo({
      fetchImpl: mockRegistryFetch("9.9.9"),
      scriptPath: "/tmp/nonexistent-project/dist/bin.js",
      commandRunner: runner,
    });
    expect(await runCli(["update"], local.io)).toBe(0);
    expect(local.out.join("")).toContain("not modified automatically");
    expect(calls.length).toBe(1);

    const upToDate = makeIo({
      fetchImpl: mockRegistryFetch("0.2.0"),
      scriptPath: "/usr/local/lib/node_modules/sovereign-legacy-office-extract/dist/bin.js",
      commandRunner: runner,
    });
    expect(await runCli(["update", "--json"], upToDate.io)).toBe(0);
    const upJson = JSON.parse(upToDate.out.join("")) as { updateAvailable: boolean; update?: unknown };
    expect(upJson.updateAvailable).toBe(false);
    expect(upJson.update).toBeUndefined();

    const failed = makeIo({
      fetchImpl: mockRegistryFetch("9.9.9"),
      scriptPath: "/usr/local/lib/node_modules/sovereign-legacy-office-extract/dist/bin.js",
      commandRunner: () => ({ status: 1, stdout: "", stderr: "permission denied" }),
    });
    expect(await runCli(["update"], failed.io)).toBe(1);
    expect(failed.err.join("")).toContain("permission denied");

    const netErr = makeIo({
      fetchImpl: (async () => {
        throw new Error("offline");
      }) as unknown as typeof fetch,
    });
    expect(await runCli(["update"], netErr.io)).toBe(1);
    expect(netErr.err.join("")).toContain("offline");
  });

  it("keeps check-update offline even when fetch would throw", async () => {
    const offline = makeIo({
      fetchImpl: (async () => {
        throw new Error("offline");
      }) as unknown as typeof fetch,
    });
    expect(await runCli(["check-update", "--from", "0.0.0", "--to", "0.2.0"], offline.io)).toBe(0);
    expect(offline.out.join("")).toContain("Features");
    expect(offline.out.join("")).toContain("Tax-law updates");
    expect(offline.err.join("")).toBe("");
  });
});
