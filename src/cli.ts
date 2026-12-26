/**
 * Programmatic CLI dispatcher for sovereign-legacy-office-extract.
 *
 * @packageDocumentation
 */
import * as fs from "node:fs/promises";
import { handleUpdateCommand } from "./updateCommand.js";
import type { CommandRunner } from "./updateCommand.js";
import { getDiagnosticCrossHint } from "./crossHints.js";
import { extractFile } from "./extract.js";
import { buildFeedbackUrl, PACKAGE_VERSION, REPO_URL } from "./feedback.js";
import { formatResultText } from "./format.js";

/** Injectable standard streams and TTY flags for CLI execution. */
export interface CliIo {
  readonly stdout: (s: string) => void;
  readonly stderr: (s: string) => void;
  readonly isTTY?: boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetchImpl?: typeof fetch;
  readonly scriptPath?: string;
  readonly commandRunner?: CommandRunner;
}

function buildHelpText(interactive: boolean): string {
  const lines = [
    `sovereign-legacy-office-extract v${PACKAGE_VERSION}`,
    "",
    "Usage:",
    "  sovereign-legacy-office-extract extract <file> [--json] [--max-chars N]",
    "  sovereign-legacy-office-extract check-update [--apply] [--dry-run] [--json]",
    "  sovereign-legacy-office-extract update [--dry-run] [--json]",
    "  sovereign-legacy-office-extract feedback --bug|--feature [--title TEXT] [--summary TEXT] [--logs TEXT] [--json]",
    "  sovereign-legacy-office-extract --help | --version",
  ];
  if (interactive) {
    lines.push("");
    lines.push(`Star on GitHub: ${REPO_URL}`);
    lines.push("Send feedback:  sovereign-legacy-office-extract feedback --bug | --feature");
  }
  return lines.join("\n");
}

function parseFlagValue(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  const prefix = `${flag}=`;
  const eq = args.find((a) => a.startsWith(prefix));
  return eq ? eq.slice(prefix.length) : undefined;
}

function flagPresent(args: readonly string[], flag: string): boolean {
  return args.some((a) => a === flag || a.startsWith(`${flag}=`));
}

function parsePositiveIntToken(raw: string): number | undefined {
  if (!/^[1-9][0-9]*$/.test(raw)) return undefined;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return undefined;
  return parsed;
}

function parseMaxChars(args: readonly string[]): { readonly ok: true; readonly value?: number } | { readonly ok: false } {
  if (!flagPresent(args, "--max-chars")) return { ok: true };
  const raw = parseFlagValue(args, "--max-chars");
  if (raw === undefined || raw.startsWith("-")) return { ok: false };
  const parsed = parsePositiveIntToken(raw);
  if (parsed === undefined) return { ok: false };
  return { ok: true, value: parsed };
}

function isKnownFlag(arg: string, boolFlags: ReadonlySet<string>, valueFlags: ReadonlySet<string>): boolean {
  if (boolFlags.has(arg) || valueFlags.has(arg)) return true;
  const eq = arg.indexOf("=");
  return eq > 0 && valueFlags.has(arg.slice(0, eq));
}

function findUnknownFlag(
  args: readonly string[],
  boolFlags: ReadonlySet<string>,
  valueFlags: ReadonlySet<string>,
): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (!arg.startsWith("-")) continue;
    if (!isKnownFlag(arg, boolFlags, valueFlags)) return arg;
    if (valueFlags.has(arg)) i++;
  }
  return undefined;
}

async function maybeEmitHint(
  result: Awaited<ReturnType<typeof extractFile>>,
  filePath: string,
  io: CliIo,
): Promise<void> {
  if (result.ok || result.status !== "unsupported") return;
  const hint = getDiagnosticCrossHint(result, filePath, await readMagicSample(filePath));
  if (hint) io.stderr(hint);
}

function formatExtractOutput(result: Awaited<ReturnType<typeof extractFile>>, json: boolean): string {
  return json ? JSON.stringify(result, null, 2) : formatResultText(result);
}

async function executeExtract(filePath: string, maxChars: number | undefined, json: boolean, io: CliIo): Promise<number> {
  try {
    const result = await extractFile(filePath, maxChars !== undefined ? { limits: { maxChars } } : {});
    io.stdout(formatExtractOutput(result, json));
    await maybeEmitHint(result, filePath, io);
    return result.ok ? 0 : 1;
  } catch (err) {
    io.stderr(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
}

const EXTRACT_BOOL_FLAGS = new Set(["--json"]);
const EXTRACT_VALUE_FLAGS = new Set(["--max-chars"]);

async function runExtractCmd(args: readonly string[], io: CliIo): Promise<number> {
  const unknown = findUnknownFlag(args, EXTRACT_BOOL_FLAGS, EXTRACT_VALUE_FLAGS);
  if (unknown !== undefined) {
    io.stderr(`Error: unknown option for extract: ${unknown}`);
    return 2;
  }
  const maxCharsRes = parseMaxChars(args);
  if (!maxCharsRes.ok) {
    io.stderr("Error: --max-chars must be a positive integer.");
    return 2;
  }
  const filePath = args.find((a, i) => !a.startsWith("-") && args[i - 1] !== "--max-chars");
  if (!filePath) {
    io.stderr("Error: missing <file> argument for extract.");
    return 2;
  }
  return executeExtract(filePath, maxCharsRes.value, args.includes("--json"), io);
}

async function readMagicSample(filePath: string): Promise<Uint8Array | undefined> {
  try {
    const fh = await fs.open(filePath, "r");
    try {
      const buf = new Uint8Array(16);
      const { bytesRead } = await fh.read(buf, 0, 16, 0);
      return buf.subarray(0, bytesRead);
    } finally {
      await fh.close();
    }
  } catch {
    return undefined;
  }
}

async function runCheckUpdateCmd(args: readonly string[], io: CliIo): Promise<number> {
  return handleUpdateCommand("check-update", args, io);
}

async function runUpdateCmd(args: readonly string[], io: CliIo): Promise<number> {
  return handleUpdateCommand("update", args, io);
}

const FEEDBACK_BOOL_FLAGS = new Set(["--bug", "--feature", "--json"]);
const FEEDBACK_VALUE_FLAGS = new Set(["--title", "--summary", "--logs"]);

function runFeedbackCmd(args: readonly string[], io: CliIo): number {
  const unknown = findUnknownFlag(args, FEEDBACK_BOOL_FLAGS, FEEDBACK_VALUE_FLAGS);
  if (unknown !== undefined) {
    io.stderr(`Error: unknown option for feedback: ${unknown}`);
    return 2;
  }
  const isBug = args.includes("--bug");
  const isFeature = args.includes("--feature");
  if (isBug === isFeature) {
    io.stderr("Error: specify exactly one of --bug or --feature.");
    return 2;
  }
  const title = parseFlagValue(args, "--title");
  const summary = parseFlagValue(args, "--summary");
  const logs = parseFlagValue(args, "--logs");
  const json = args.includes("--json");

  const opts = {
    type: isBug ? ("bug" as const) : ("feature" as const),
    ...(title !== undefined ? { title } : {}),
    ...(summary !== undefined ? { summary } : {}),
    ...(logs !== undefined ? { logs } : {}),
  };
  const url = buildFeedbackUrl(opts);

  if (json) {
    io.stdout(JSON.stringify({ type: opts.type, url, repo: REPO_URL }, null, 2));
  } else {
    io.stdout(`Redacted ${opts.type} report URL:\n${url}\n\nStar on GitHub: ${REPO_URL}`);
  }
  return 0;
}

/**
 * Runs the CLI with the provided argv slice (excluding node and script path).
 */
const HELP_CMDS = new Set(["-h", "--help", "help"]);
const VERSION_CMDS = new Set(["-v", "--version"]);
type CliHandler = (args: readonly string[], io: CliIo) => Promise<number> | number;
const CMD_TABLE: ReadonlyMap<string, CliHandler> = new Map<string, CliHandler>([
  ["extract", runExtractCmd],
  ["check-update", runCheckUpdateCmd],
  ["update", runUpdateCmd],
  ["feedback", runFeedbackCmd],
]);

function rejectBareCommandExtras(cmd: string, argv: readonly string[], io: CliIo): number | undefined {
  const extra = argv[1];
  if (extra === undefined) return undefined;
  io.stderr(`Error: unknown option for ${cmd}: ${extra}`);
  return 2;
}

function dispatchHelpOrVersion(
  cmd: string,
  argv: readonly string[],
  io: CliIo,
  interactive: boolean,
): number | undefined {
  if (!HELP_CMDS.has(cmd) && !VERSION_CMDS.has(cmd)) return undefined;
  const rejected = rejectBareCommandExtras(cmd, argv, io);
  if (rejected !== undefined) return rejected;
  io.stdout(HELP_CMDS.has(cmd) ? buildHelpText(interactive) : PACKAGE_VERSION);
  return 0;
}

/** Parse CLI arguments and run extraction, update check, or feedback commands. */
export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  const env = io.env ?? process.env;
  const interactive = Boolean(io.isTTY) && !env["CI"];
  const cmd = argv[0];

  if (!cmd) {
    io.stdout(buildHelpText(interactive));
    return 0;
  }
  const helpOrVersion = dispatchHelpOrVersion(cmd, argv, io, interactive);
  if (helpOrVersion !== undefined) return helpOrVersion;
  const handler = CMD_TABLE.get(cmd);
  if (handler !== undefined) return handler(argv.slice(1), io);

  io.stderr(`Unknown command: ${cmd}. Run with --help for usage.`);
  return 2;
}
