/**
 * Shared CLI I/O contract. Kept separate from the dispatcher to avoid import cycles.
 *
 * @packageDocumentation
 */
import type { CommandRunner } from "./selfUpdate.js";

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
