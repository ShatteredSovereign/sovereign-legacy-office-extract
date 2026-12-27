/**
 * CLI handler for explicit opt-in npm `update`. Never runs on startup.
 *
 * @packageDocumentation
 */

import { checkUpdate } from "./checkUpdate.js";
import { PACKAGE_VERSION } from "./feedback.js";
import {
  applyUpdate,
  detectInstallMode,
  detectLocalPackageManager,
  isGlobalInstall,
} from "./selfUpdate.js";
import type { CommandRunner, InstallMode, UpdateOutcome } from "./selfUpdate.js";
import type { CheckUpdateResult } from "./types.js";

export type { CommandRunner } from "./selfUpdate.js";

/** Process I/O subset needed by the update command. */
export interface UpdateIo {
  readonly stdout: (chunk: string) => void;
  readonly stderr: (chunk: string) => void;
  readonly fetchImpl?: typeof fetch;
  readonly scriptPath?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly commandRunner?: CommandRunner;
}

const PACKAGE_NAME = "sovereign-legacy-office-extract";
const ALLOWED_FLAGS = new Set(["--json", "--dry-run", "--quiet"]);

interface UpdateFlags {
  readonly json: boolean;
  readonly dryRun: boolean;
  readonly error?: string;
}

function parseUpdateFlags(args: readonly string[]): UpdateFlags {
  const unknown = args.find((a) => !ALLOWED_FLAGS.has(a));
  const flags = new Set(args);
  const base = { json: flags.has("--json"), dryRun: flags.has("--dry-run") };
  if (unknown !== undefined) return { ...base, error: `Unknown option for update: ${unknown}` };
  return base;
}

function detectMode(io: UpdateIo): { readonly mode: InstallMode; readonly scriptPath: string | undefined } {
  const scriptPath = io.scriptPath ?? process.argv[1];
  return { mode: detectInstallMode({ scriptPath, env: io.env ?? {} }), scriptPath };
}

function describeOutcome(result: CheckUpdateResult, outcome: UpdateOutcome): string {
  const head = `Update available: ${result.currentVersion} -> ${result.latestVersion ?? ""} (install: ${outcome.installMode})`;
  if (outcome.applied) return `${head}\nUpdated with: ${outcome.upgradeCommand}`;
  if (outcome.dryRun) return `${head}\nDry run: would run: ${outcome.upgradeCommand}`;
  if (isGlobalInstall(outcome.installMode)) return `${head}\nRun: ${outcome.upgradeCommand}`;
  return `${head}\nThis install is not modified automatically. To upgrade, run:\n  ${outcome.upgradeCommand}`;
}

function finishApply(result: CheckUpdateResult, flags: UpdateFlags, io: UpdateIo): number {
  const { mode, scriptPath } = detectMode(io);
  const outcome = applyUpdate({
    packageName: PACKAGE_NAME,
    installMode: mode,
    localManager: detectLocalPackageManager(scriptPath),
    dryRun: flags.dryRun,
    ...(io.commandRunner !== undefined ? { runner: io.commandRunner } : {}),
  });
  if (flags.json) {
    io.stdout(JSON.stringify({ ...result, update: outcome }, null, 2) + "");
    return outcome.error === undefined ? 0 : 1;
  }
  if (outcome.error !== undefined) {
    io.stderr(`Update failed: ${outcome.error}\nRun manually: ${outcome.upgradeCommand}`);
    return 1;
  }
  io.stdout(describeOutcome(result, outcome));
  return 0;
}

function reportNoChange(result: CheckUpdateResult, flags: UpdateFlags, io: UpdateIo): number {
  if (flags.json) {
    io.stdout(JSON.stringify(result, null, 2) + "");
    return result.status === "error" ? 1 : 0;
  }
  if (result.status === "error") {
    io.stderr(`${result.message}`);
    return 1;
  }
  io.stdout(`${result.message}`);
  return 0;
}

/**
 * Handle `update [--dry-run] [--json]`. Queries npm only because the user
 * explicitly ran this command. `check-update` is a separate offline changelog command.
 */
export async function handleUpdateCommand(
  args: readonly string[],
  io: UpdateIo,
  version: string = PACKAGE_VERSION,
): Promise<number> {
  const flags = parseUpdateFlags(args);
  if (flags.error !== undefined) {
    io.stderr(`${flags.error}`);
    return 2;
  }
  const result = await checkUpdate({
    currentVersion: version,
    ...(io.fetchImpl !== undefined ? { fetchImpl: io.fetchImpl } : {}),
  });
  const canApply = result.status !== "error" && result.updateAvailable;
  return canApply ? finishApply(result, flags, io) : reportNoChange(result, flags, io);
}
