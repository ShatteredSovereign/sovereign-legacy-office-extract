/**
 * Local first-launch What's New state. Never phones home and refuses vault paths.
 *
 * @packageDocumentation
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { compareSemver, normalizeVersion } from "./changelogParse.js";
import { assertSafeLocalPath } from "./safePath.js";

const MAX_STATE_BYTES = 4096;
const PACKAGE_DIR = "sovereign-legacy-office-extract";
const STATE_FILE = "whats-new.json";

/** Resolve the default local state path. Override with SOVEREIGN_WHATS_NEW_STATE. */
export function resolveWhatsNewStatePath(
  env: Readonly<Record<string, string | undefined>>,
  home: string = os.homedir(),
): string {
  const override = env["SOVEREIGN_WHATS_NEW_STATE"]?.trim();
  if (override !== undefined && override !== "") return override;
  const xdg = env["XDG_CONFIG_HOME"]?.trim();
  const base = xdg !== undefined && xdg !== "" ? xdg : path.join(home, ".config");
  return path.join(base, PACKAGE_DIR, STATE_FILE);
}

function safeResolvedPath(statePath: unknown): string | null {
  if (typeof statePath !== "string") return null;
  const safe = assertSafeLocalPath(statePath, "What's New state path");
  return safe.ok ? safe.path : null;
}

function readStateFile(resolved: string): string | null {
  try {
    const stat = fs.lstatSync(resolved);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_STATE_BYTES) return null;
    return fs.readFileSync(resolved, "utf8");
  } catch {
    // intentional-fallback: missing or unreadable state is treated as unseen.
    return null;
  }
}

function parseLastSeenVersion(raw: string): string | null {
  try {
    const parsed = JSON.parse(raw) as { lastSeenVersion?: unknown };
    return normalizeVersion(parsed.lastSeenVersion);
  } catch {
    // intentional-fallback: malformed What's New state is treated as unseen.
    return null;
  }
}

/** Read the last dismissed version. Missing, malformed, or unsafe paths return null. */
export function readLastSeenVersion(statePath: unknown): string | null {
  const resolved = safeResolvedPath(statePath);
  if (resolved === null) return null;
  const raw = readStateFile(resolved);
  if (raw === null) return null;
  return parseLastSeenVersion(raw);
}

function writeStateFile(resolved: string, version: string): boolean {
  try {
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, `${JSON.stringify({ lastSeenVersion: version }, null, 2)}\n`, "utf8");
    return true;
  } catch {
    // intentional-fallback: a failed state write is reported to the caller as false.
    return false;
  }
}

/** Persist `version` as dismissed. Returns false when the path is unsafe or the write fails. */
export function markVersionSeen(statePath: unknown, version: unknown): boolean {
  const resolved = safeResolvedPath(statePath);
  const normalized = normalizeVersion(version);
  if (resolved === null || normalized === null) return false;
  return writeStateFile(resolved, normalized);
}

/** True on first launch and after an upgrade that has not been dismissed. */
export function shouldShowWhatsNew(statePath: unknown, currentVersion: unknown): boolean {
  const current = normalizeVersion(currentVersion);
  if (current === null) return false;
  if (safeResolvedPath(statePath) === null) return false;
  const lastSeen = readLastSeenVersion(statePath);
  if (lastSeen === null) return true;
  return compareSemver(current, lastSeen) > 0;
}

/** True when a state path is a vault, secret, symlink, traversal, or file-as-parent location. */
export function isUnsafeStatePath(statePath: string): boolean {
  return !assertSafeLocalPath(statePath, "What's New state path").ok;
}
