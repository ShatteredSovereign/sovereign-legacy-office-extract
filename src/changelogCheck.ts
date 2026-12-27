/**
 * Local changelog/manifest comparison for user-initiated offline `check-update`.
 *
 * @packageDocumentation
 */
import { computeChangelogDelta, formatChangelogDelta, type ChangelogDelta } from "./changelogDelta.js";
import { readLocalChangelogMarkdown, readUserChangelogFile } from "./changelogLoad.js";
import { PACKAGE_VERSION } from "./feedback.js";

/** Optional changelog comparison inputs for `check-update`. */
export interface ChangelogCheckOptions {
  readonly changelogPath: string;
  readonly manifestPath: string;
  readonly fromVersion: string;
  readonly toVersion: string;
}

/** Inputs needed to locate the local changelog. */
export interface ChangelogCheckContext {
  readonly scriptPath?: string;
}

/** Successful local changelog comparison. */
export interface ChangelogCheckResult {
  readonly ok: true;
  readonly delta: ChangelogDelta;
  readonly text: string;
}

function loadComparisonSource(
  options: ChangelogCheckOptions,
  context: ChangelogCheckContext,
): { readonly ok: true; readonly text: string } | { readonly ok: false; readonly error: string } {
  const specified = options.changelogPath.length > 0 ? options.changelogPath : options.manifestPath;
  if (specified.length > 0) {
    const loaded = readUserChangelogFile(specified);
    return loaded.ok ? { ok: true, text: loaded.text } : { ok: false, error: loaded.error };
  }
  const local = readLocalChangelogMarkdown(context.scriptPath, process.cwd());
  if (local === null) return { ok: false, error: "Could not read local CHANGELOG.md." };
  return { ok: true, text: local };
}

function resolveBound(raw: string, fallback: string): string {
  return raw.length > 0 ? raw : fallback;
}

/** Load the local or user-specified changelog and compute a multi-version delta. */
export function compareLocalChangelog(
  options: ChangelogCheckOptions,
  context: ChangelogCheckContext,
): ChangelogCheckResult | { readonly ok: false; readonly error: string } {
  const loaded = loadComparisonSource(options, context);
  if (!loaded.ok) return loaded;
  const from = resolveBound(options.fromVersion, "0.0.0");
  const to = resolveBound(options.toVersion, PACKAGE_VERSION);
  const delta = computeChangelogDelta(loaded.text, from, to);
  return { ok: true, delta, text: formatChangelogDelta(delta, "text").trimEnd() };
}
