/**
 * CLI handler for `feedback`.
 *
 * @packageDocumentation
 */
import type { CliIo } from "./cliIo.js";
import { findUnknownFlag, isMissingFlagValue, isOptionToken, readFlagValue } from "./cliFlags.js";
import { buildFeedbackUrl, REPO_URL } from "./feedback.js";

const FEEDBACK_BOOL_FLAGS = new Set(["--bug", "--feature", "--json"]);
const FEEDBACK_VALUE_FLAGS = new Set(["--title", "--summary", "--logs"]);

function readOptionalFeedbackValue(
  args: readonly string[],
  flag: string,
): { readonly ok: true; readonly value?: string } | { readonly ok: false; readonly error: string } {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg !== flag && !arg.startsWith(`${flag}=`)) continue;
    const read = readFlagValue(args, i, flag);
    if (read.error !== undefined || read.value === undefined || isMissingFlagValue(read.value)) {
      return { ok: false, error: `${flag} requires a value.` };
    }
    return { ok: true, value: read.value };
  }
  return { ok: true };
}

function findFeedbackExtra(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (isOptionToken(arg)) continue;
    const prev = args[i - 1] ?? "";
    if (!FEEDBACK_VALUE_FLAGS.has(prev)) return arg;
  }
  return undefined;
}

function readFeedbackFields(args: readonly string[]):
  | { readonly ok: true; readonly title?: string; readonly summary?: string; readonly logs?: string }
  | { readonly ok: false; readonly error: string } {
  const title = readOptionalFeedbackValue(args, "--title");
  const summary = readOptionalFeedbackValue(args, "--summary");
  const logs = readOptionalFeedbackValue(args, "--logs");
  if (!title.ok) return title;
  if (!summary.ok) return summary;
  if (!logs.ok) return logs;
  return {
    ok: true,
    ...(title.value !== undefined ? { title: title.value } : {}),
    ...(summary.value !== undefined ? { summary: summary.value } : {}),
    ...(logs.value !== undefined ? { logs: logs.value } : {}),
  };
}

function feedbackUsageError(args: readonly string[]): string | undefined {
  const unknown = findUnknownFlag(args, FEEDBACK_BOOL_FLAGS, FEEDBACK_VALUE_FLAGS);
  if (unknown !== undefined) return `unknown option for feedback: ${unknown}`;
  const extra = findFeedbackExtra(args);
  if (extra !== undefined) return `Unexpected argument for feedback: ${extra}`;
  if (args.includes("--bug") === args.includes("--feature")) return "specify exactly one of --bug or --feature.";
  return undefined;
}

function emitFeedback(args: readonly string[], io: CliIo, url: string, type: "bug" | "feature"): void {
  if (args.includes("--json")) io.stdout(JSON.stringify({ type, url, repo: REPO_URL }, null, 2));
  else io.stdout(`Redacted ${type} report URL:\n${url}\n\nStar on GitHub: ${REPO_URL}`);
}

/** Handle `feedback --bug|--feature [--title TEXT] [--summary TEXT] [--logs TEXT] [--json]`. */
export function runFeedbackCmd(args: readonly string[], io: CliIo): number {
  const usage = feedbackUsageError(args);
  if (usage !== undefined) {
    io.stderr(`Error: ${usage}`);
    return 2;
  }
  const fields = readFeedbackFields(args);
  if (!fields.ok) {
    io.stderr(`Error: ${fields.error}`);
    return 2;
  }
  const type = args.includes("--bug") ? "bug" : "feature";
  const url = buildFeedbackUrl({
    type,
    ...(fields.title !== undefined ? { title: fields.title } : {}),
    ...(fields.summary !== undefined ? { summary: fields.summary } : {}),
    ...(fields.logs !== undefined ? { logs: fields.logs } : {}),
  });
  emitFeedback(args, io, url, type);
  return 0;
}
