/**
 * User-initiated What's New CLI. Local changelog and state only; never phones home.
 *
 * @packageDocumentation
 */
import type { CliIo } from "./cliIo.js";
import { isOptionToken, readFlagValue } from "./cliFlags.js";
import { computeChangelogDelta, formatChangelogDelta } from "./changelogDelta.js";
import { readLocalChangelogMarkdown, readUserChangelogFile } from "./changelogLoad.js";
import { PACKAGE_VERSION } from "./feedback.js";
import { assertSafeLocalPath } from "./safePath.js";
import {
  markVersionSeen,
  readLastSeenVersion,
  resolveWhatsNewStatePath,
  shouldShowWhatsNew,
} from "./whatsNewState.js";

interface WhatsNewFlags {
  json: boolean;
  all: boolean;
  dismiss: boolean;
  statePath: string;
  changelogPath: string;
  error?: string;
}

const BOOL_FLAGS: ReadonlyMap<string, "json" | "all" | "dismiss"> = new Map([
  ["--json", "json"],
  ["--all", "all"],
  ["--dismiss", "dismiss"],
]);

function emptyFlags(): WhatsNewFlags {
  return { json: false, all: false, dismiss: false, statePath: "", changelogPath: "" };
}

function applyWhatsNewValue(
  args: readonly string[],
  index: number,
  state: WhatsNewFlags,
  flag: string,
): { nextIndex: number; error?: string } {
  const read = readFlagValue(args, index, flag);
  if (read.error !== undefined || read.value === undefined) {
    return { nextIndex: index, error: read.error ?? `${flag} requires a value.` };
  }
  if (flag === "--state") state.statePath = read.value;
  else state.changelogPath = read.value;
  return { nextIndex: read.nextIndex };
}

function whatsNewValueFlag(arg: string): string | undefined {
  if (arg === "--state" || arg.startsWith("--state=")) return "--state";
  if (arg === "--changelog" || arg.startsWith("--changelog=")) return "--changelog";
  return undefined;
}

function applyWhatsNewToken(args: readonly string[], index: number, state: WhatsNewFlags): { nextIndex: number; error?: string } {
  const arg = args[index] ?? "";
  const boolKey = BOOL_FLAGS.get(arg);
  if (boolKey !== undefined) {
    state[boolKey] = true;
    return { nextIndex: index };
  }
  const valueFlag = whatsNewValueFlag(arg);
  if (valueFlag !== undefined) return applyWhatsNewValue(args, index, state, valueFlag);
  if (isOptionToken(arg)) return { nextIndex: index, error: `Unknown option for whats-new: ${arg}` };
  return { nextIndex: index, error: `Unexpected argument for whats-new: ${arg}` };
}

function parseWhatsNewArgs(args: readonly string[]): WhatsNewFlags {
  const state = emptyFlags();
  for (let i = 0; i < args.length; i++) {
    const step = applyWhatsNewToken(args, i, state);
    if (step.error !== undefined) return { ...state, error: step.error };
    i = step.nextIndex;
  }
  return state;
}

function resolveStatePath(flags: WhatsNewFlags, io: CliIo): string {
  if (flags.statePath.length > 0) return flags.statePath;
  return resolveWhatsNewStatePath(io.env ?? {});
}

function loadMarkdown(flags: WhatsNewFlags, io: CliIo): { text?: string; error?: string } {
  if (flags.changelogPath.length > 0) {
    const loaded = readUserChangelogFile(flags.changelogPath);
    return loaded.ok ? { text: loaded.text } : { error: loaded.error };
  }
  const local = readLocalChangelogMarkdown(io.scriptPath, process.cwd());
  if (local === null) return { error: "Could not read local CHANGELOG.md." };
  return { text: local };
}

function emitWhatsNew(flags: WhatsNewFlags, io: CliIo, statePath: string, markdown: string): number {
  const from = flags.all ? "0.0.0" : (readLastSeenVersion(statePath) ?? "0.0.0");
  const delta = computeChangelogDelta(markdown, from, PACKAGE_VERSION);
  const show = flags.all || shouldShowWhatsNew(statePath, PACKAGE_VERSION);
  if (flags.json) {
    io.stdout(JSON.stringify({ show, version: PACKAGE_VERSION, dismissed: false, delta }, null, 2));
    return 0;
  }
  if (!show) {
    io.stdout("No unseen release notes.");
    return 0;
  }
  io.stdout(formatChangelogDelta(delta, "text").trimEnd());
  io.stdout("Run sovereign-legacy-office-extract whats-new --dismiss to hide these notes.");
  return 0;
}

function refuseUnsafeState(statePath: string, io: CliIo): number | null {
  const safe = assertSafeLocalPath(statePath, "What's New state path");
  if (safe.ok) return null;
  io.stderr(`Error: ${safe.error}`);
  return 2;
}

function dismissWhatsNew(flags: WhatsNewFlags, io: CliIo, statePath: string): number {
  if (!markVersionSeen(statePath, PACKAGE_VERSION)) {
    io.stderr("Error: Could not write What's New state.");
    return 1;
  }
  if (flags.json) io.stdout(JSON.stringify({ dismissed: true, version: PACKAGE_VERSION }, null, 2));
  else io.stdout(`Dismissed What's New for ${PACKAGE_VERSION}.`);
  return 0;
}

/** Handle `whats-new [--dismiss] [--state <path>] [--changelog <path>] [--json]`. */
export function runWhatsNew(args: readonly string[], io: CliIo): number {
  const flags = parseWhatsNewArgs(args);
  if (flags.error !== undefined) {
    io.stderr(`Error: ${flags.error}`);
    return 2;
  }
  const statePath = resolveStatePath(flags, io);
  const refused = refuseUnsafeState(statePath, io);
  if (refused !== null) return refused;
  if (flags.dismiss) return dismissWhatsNew(flags, io, statePath);
  const loaded = loadMarkdown(flags, io);
  if (loaded.text === undefined) {
    io.stderr(`Error: ${loaded.error ?? "Could not load changelog."}`);
    return 2;
  }
  return emitWhatsNew(flags, io, statePath, loaded.text);
}