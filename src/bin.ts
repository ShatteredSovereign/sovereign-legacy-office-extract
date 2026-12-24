#!/usr/bin/env node
/**
 * Executable CLI entrypoint for sovereign-legacy-office-extract.
 *
 * @packageDocumentation
 */
import { runCli } from "./cli.js";
import { PACKAGE_VERSION } from "./feedback.js";
import { buildAgeHintLine, TOOL_RELEASE_DATE } from "./updateNotice.js";

const argv = process.argv.slice(2);
const exitCode = await runCli(argv, {
  stdout: (s) => process.stdout.write(`${s}\n`),
  stderr: (s) => process.stderr.write(`${s}\n`),
  isTTY: Boolean(process.stdout.isTTY),
  ...(process.argv[1] !== undefined ? { scriptPath: process.argv[1] } : {}),
  env: process.env,
});

const ageHint = buildAgeHintLine({
  toolName: "sovereign-legacy-office-extract",
  version: PACKAGE_VERSION,
  releaseDate: TOOL_RELEASE_DATE,
  now: new Date(),
  isStderrTty: Boolean(process.stderr.isTTY),
  argv,
  env: process.env,
});
if (ageHint !== null) process.stderr.write(ageHint + "\n");

process.exitCode = exitCode;
