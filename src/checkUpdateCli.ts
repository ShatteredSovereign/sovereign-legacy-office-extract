/**
 * Offline `check-update` CLI. Compares the installed version to a local changelog
 * or user-specified manifest. Never phones home.
 *
 * @packageDocumentation
 */
import { compareLocalChangelog } from "./changelogCheck.js";
import { normalizeVersion } from "./changelogParse.js";
import type { CliIo } from "./cliIo.js";
import { isOptionToken, readFlagValue } from "./cliFlags.js";
import { PACKAGE_VERSION } from "./feedback.js";
import { readLastSeenVersion, resolveWhatsNewStatePath } from "./whatsNewState.js";

interface CheckUpdateFlags {
  json: boolean;
  changelogPath: string;
  manifestPath: string;
  fromVersion: string;
  toVersion: string;
  error?: string;
}

const VALUE_FLAGS = new Set(["--changelog", "--manifest", "--from", "--to"]);

function emptyFlags(): CheckUpdateFlags {
  return { json: false, changelogPath: "", manifestPath: "", fromVersion: "", toVersion: "" };
}

function assignValue(state: CheckUpdateFlags, flag: string, value: string): void {
  if (flag === "--changelog") state.changelogPath = value;
  else if (flag === "--manifest") state.manifestPath = value;
  else if (flag === "--from") state.fromVersion = value;
  else state.toVersion = value;
}

function applyCheckUpdateToken(
  args: readonly string[],
  index: number,
  state: CheckUpdateFlags,
): { nextIndex: number; error?: string } {
  const arg = args[index] ?? "";
  if (arg === "--json") {
    state.json = true;
    return { nextIndex: index };
  }
  const flag = arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg;
  if (VALUE_FLAGS.has(flag)) {
    const read = readFlagValue(args, index, flag);
    if (read.error !== undefined || read.value === undefined) {
      return { nextIndex: index, error: read.error ?? `${flag} requires a value.` };
    }
    assignValue(state, flag, read.value);
    return { nextIndex: read.nextIndex };
  }
  if (isOptionToken(arg)) return { nextIndex: index, error: `Unknown option for check-update: ${arg}` };
  return { nextIndex: index, error: `Unexpected argument for check-update: ${arg}` };
}

function parseCheckUpdateArgs(args: readonly string[]): CheckUpdateFlags {
  const state = emptyFlags();
  for (let i = 0; i < args.length; i++) {
    const step = applyCheckUpdateToken(args, i, state);
    if (step.error !== undefined) return { ...state, error: step.error };
    i = step.nextIndex;
  }
  return state;
}

function validateBounds(flags: CheckUpdateFlags): string | undefined {
  if (flags.changelogPath.length > 0 && flags.manifestPath.length > 0) {
    return "Specify only one of --changelog or --manifest.";
  }
  if (flags.fromVersion.length > 0 && normalizeVersion(flags.fromVersion) === null) {
    return "--from must be a semantic version.";
  }
  if (flags.toVersion.length > 0 && normalizeVersion(flags.toVersion) === null) {
    return "--to must be a semantic version.";
  }
  return undefined;
}

function defaultFromVersion(io: CliIo): string {
  const statePath = resolveWhatsNewStatePath(io.env ?? {});
  return readLastSeenVersion(statePath) ?? "0.0.0";
}

/** Handle `check-update [--changelog|--manifest path] [--from v] [--to v] [--json]`. */
export function runCheckUpdate(args: readonly string[], io: CliIo): number {
  const flags = parseCheckUpdateArgs(args);
  if (flags.error !== undefined) {
    io.stderr(`Error: ${flags.error}`);
    return 2;
  }
  const invalid = validateBounds(flags);
  if (invalid !== undefined) {
    io.stderr(`Error: ${invalid}`);
    return 2;
  }
  const compared = compareLocalChangelog(
    {
      changelogPath: flags.changelogPath,
      manifestPath: flags.manifestPath,
      fromVersion: flags.fromVersion.length > 0 ? flags.fromVersion : defaultFromVersion(io),
      toVersion: flags.toVersion.length > 0 ? flags.toVersion : PACKAGE_VERSION,
    },
    io.scriptPath !== undefined ? { scriptPath: io.scriptPath } : {},
  );
  if (!compared.ok) {
    io.stderr(`Error: ${compared.error}`);
    return 2;
  }
  if (flags.json) io.stdout(JSON.stringify({ currentVersion: PACKAGE_VERSION, delta: compared.delta }, null, 2));
  else io.stdout(compared.text);
  return 0;
}
