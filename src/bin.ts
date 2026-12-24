#!/usr/bin/env node
/**
 * Executable CLI entrypoint for sovereign-legacy-office-extract.
 *
 * @packageDocumentation
 */
import { runCli } from "./cli.js";

const exitCode = await runCli(process.argv.slice(2), {
  stdout: (s) => process.stdout.write(`${s}\n`),
  stderr: (s) => process.stderr.write(`${s}\n`),
  isTTY: Boolean(process.stdout.isTTY),
  env: process.env,
});
process.exitCode = exitCode;
