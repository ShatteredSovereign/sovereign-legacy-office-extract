/**
 * CLI handler for `extract`.
 *
 * @packageDocumentation
 */
import * as fs from "node:fs/promises";
import type { CliIo } from "./cliIo.js";
import { findUnknownFlag, isOptionToken, readFlagValue } from "./cliFlags.js";
import { getDiagnosticCrossHint } from "./crossHints.js";
import { extractFile } from "./extract.js";
import { formatResultText } from "./format.js";

const EXTRACT_BOOL_FLAGS = new Set(["--json"]);
const EXTRACT_VALUE_FLAGS = new Set(["--max-chars"]);

function parsePositiveIntToken(raw: string): number | undefined {
  if (!/^[1-9][0-9]*$/.test(raw)) return undefined;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return undefined;
  return parsed;
}

function parseMaxChars(args: readonly string[]): { readonly ok: true; readonly value?: number } | { readonly ok: false } {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg !== "--max-chars" && !arg.startsWith("--max-chars=")) continue;
    const read = readFlagValue(args, i, "--max-chars");
    if (read.error !== undefined || read.value === undefined) return { ok: false };
    const parsed = parsePositiveIntToken(read.value);
    if (parsed === undefined) return { ok: false };
    return { ok: true, value: parsed };
  }
  return { ok: true };
}

function extractPositionals(args: readonly string[]): string[] {
  const files: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--max-chars") {
      i += 1;
      continue;
    }
    if (!isOptionToken(arg)) files.push(arg);
  }
  return files;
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
    // intentional-fallback: magic-byte hints are best-effort and must not fail extract.
    return undefined;
  }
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

function extractOptions(maxChars: number | undefined): { limits: { maxChars: number } } | Record<string, never> {
  return maxChars !== undefined ? { limits: { maxChars } } : {};
}

function formatExtractFailure(err: unknown): string {
  return `Error: ${err instanceof Error ? err.message : String(err)}`;
}

async function executeExtract(filePath: string, maxChars: number | undefined, json: boolean, io: CliIo): Promise<number> {
  try {
    const result = await extractFile(filePath, extractOptions(maxChars));
    io.stdout(json ? JSON.stringify(result, null, 2) : formatResultText(result));
    await maybeEmitHint(result, filePath, io);
    return result.ok ? 0 : 1;
  } catch (err) {
    io.stderr(formatExtractFailure(err));
    return 2;
  }
}

/** Handle `extract <file> [--json] [--max-chars N]`. */
export async function runExtractCmd(args: readonly string[], io: CliIo): Promise<number> {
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
  const files = extractPositionals(args);
  if (files.length === 0) {
    io.stderr("Error: missing <file> argument for extract.");
    return 2;
  }
  if (files.length > 1) {
    io.stderr("Error: extract accepts exactly one <file> argument.");
    return 2;
  }
  return executeExtract(files[0] ?? "", maxCharsRes.value, args.includes("--json"), io);
}
