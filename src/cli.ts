/**
 * Programmatic CLI dispatcher for sovereign-legacy-office-extract.
 *
 * @packageDocumentation
 */
import { runCheckUpdate } from "./checkUpdateCli.js";
import { buildHelpText } from "./cliHelp.js";
import type { CliIo } from "./cliIo.js";
import { runExtractCmd } from "./extractCli.js";
import { runFeedbackCmd } from "./feedbackCli.js";
import { PACKAGE_VERSION } from "./feedback.js";
import { handleUpdateCommand } from "./updateCommand.js";
import { runWhatsNew } from "./whatsNewCli.js";

export type { CliIo } from "./cliIo.js";

const HELP_CMDS = new Set(["-h", "--help", "help"]);
const VERSION_CMDS = new Set(["-v", "--version"]);
type CliHandler = (args: readonly string[], io: CliIo) => Promise<number> | number;
const CMD_TABLE: ReadonlyMap<string, CliHandler> = new Map<string, CliHandler>([
  ["extract", runExtractCmd],
  ["check-update", (args, io) => runCheckUpdate(args, io)],
  ["whats-new", (args, io) => runWhatsNew(args, io)],
  ["update", (args, io) => handleUpdateCommand(args, io)],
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

/** Parse CLI arguments and run extraction, update check, What's New, or feedback commands. */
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
