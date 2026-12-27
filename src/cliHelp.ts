/**
 * CLI help text for sovereign-legacy-office-extract.
 *
 * @packageDocumentation
 */
import { PACKAGE_VERSION, REPO_URL } from "./feedback.js";

/** Build `--help` output. Interactive TTY sessions also get GitHub/feedback links. */
export function buildHelpText(interactive: boolean): string {
  const lines = [
    `sovereign-legacy-office-extract v${PACKAGE_VERSION}`,
    "",
    "Usage:",
    "  sovereign-legacy-office-extract extract <file> [--json] [--max-chars N]",
    "  sovereign-legacy-office-extract check-update [--changelog PATH|--manifest PATH] [--from VER] [--to VER] [--json]",
    "  sovereign-legacy-office-extract whats-new [--dismiss] [--state PATH] [--changelog PATH] [--all] [--json]",
    "  sovereign-legacy-office-extract update [--dry-run] [--json]",
    "  sovereign-legacy-office-extract feedback --bug|--feature [--title TEXT] [--summary TEXT] [--logs TEXT] [--json]",
    "  sovereign-legacy-office-extract --help | --version",
    "",
    "check-update and whats-new are user-initiated and offline. They read a local",
    "CHANGELOG.md or a path you pass; they never phone home.",
    "This tool is part of the Sovereign Suite for Grok Build and is BYOK-only.",
  ];
  if (interactive) {
    lines.push("");
    lines.push(`Star on GitHub: ${REPO_URL}`);
    lines.push("Send feedback:  sovereign-legacy-office-extract feedback --bug | --feature");
  }
  return lines.join("\n");
}
