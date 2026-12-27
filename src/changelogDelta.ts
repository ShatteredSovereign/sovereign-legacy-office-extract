/**
 * Multi-version changelog delta aggregator and What's New formatter.
 *
 * @packageDocumentation
 */
import {
  compareSemver,
  normalizeVersion,
  parseChangelogMarkdown,
  parseReleaseManifest,
  type ChangelogRelease,
} from "./changelogParse.js";

/** Aggregated notes between two versions, plus per-release metadata. */
export interface ChangelogDelta {
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly releases: readonly ChangelogRelease[];
  readonly features: readonly string[];
  readonly bugFixes: readonly string[];
  readonly taxLawUpdates: readonly string[];
  readonly changed: readonly string[];
}

/** Output formats supported by {@link formatChangelogDelta}. */
export type ChangelogDeltaFormat = "text" | "markdown" | "json";

const GROUP_TITLES = [
  ["features", "Features"],
  ["bugFixes", "Bug fixes"],
  ["taxLawUpdates", "Tax-law updates"],
  ["changed", "Changed"],
] as const;

function emptyDelta(fromVersion: string, toVersion: string): ChangelogDelta {
  return { fromVersion, toVersion, releases: [], features: [], bugFixes: [], taxLawUpdates: [], changed: [] };
}

function parseJsonSource(source: string): ChangelogRelease[] | null {
  try {
    return parseReleaseManifest(JSON.parse(source) as unknown);
  } catch {
    // intentional-fallback: invalid JSON falls through to markdown parsing.
    return null;
  }
}

function loadReleases(source: unknown): ChangelogRelease[] {
  if (typeof source !== "string") return parseReleaseManifest(source);
  const trimmed = source.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return parseChangelogMarkdown(source);
  return parseJsonSource(source) ?? parseChangelogMarkdown(source);
}

function isReleaseInDelta(release: ChangelogRelease, fromNorm: string, toNorm: string): boolean {
  if (release.version === "unreleased") return false;
  const version = normalizeVersion(release.version);
  if (version === null) return false;
  return compareSemver(version, fromNorm) > 0 && compareSemver(version, toNorm) <= 0;
}

function flattenGroup(
  releases: readonly ChangelogRelease[],
  group: "features" | "bugFixes" | "taxLawUpdates" | "changed",
): string[] {
  const items: string[] = [];
  for (const release of releases) items.push(...release[group]);
  return items;
}

function buildDelta(from: string, to: string, releases: readonly ChangelogRelease[]): ChangelogDelta {
  return {
    fromVersion: from,
    toVersion: to,
    releases,
    features: flattenGroup(releases, "features"),
    bugFixes: flattenGroup(releases, "bugFixes"),
    taxLawUpdates: flattenGroup(releases, "taxLawUpdates"),
    changed: flattenGroup(releases, "changed"),
  };
}

/**
 * Aggregate every release strictly greater than `fromVersion` and less than or
 * equal to `toVersion`. `source` may be markdown, a JSON manifest, or a release array.
 */
export function computeChangelogDelta(source: unknown, fromVersion: unknown, toVersion: unknown): ChangelogDelta {
  const from = typeof fromVersion === "string" ? fromVersion : "";
  const to = typeof toVersion === "string" ? toVersion : "";
  const fromNorm = normalizeVersion(from);
  const toNorm = normalizeVersion(to);
  if (fromNorm === null || toNorm === null) return emptyDelta(from, to);
  const selected = loadReleases(source).filter((release) => isReleaseInDelta(release, fromNorm, toNorm));
  selected.sort((a, b) => compareSemver(b.version, a.version));
  return buildDelta(from, to, selected);
}

/** Return true when a delta contains at least one grouped note. */
export function changelogDeltaHasNotes(delta: ChangelogDelta): boolean {
  return delta.features.length + delta.bugFixes.length + delta.taxLawUpdates.length + delta.changed.length > 0;
}

function displayVersion(raw: string): string {
  const normalized = normalizeVersion(raw);
  return normalized === null ? raw : `v${normalized}`;
}

function appendGroup(lines: string[], items: readonly string[], title: string, markdown: boolean): void {
  if (items.length === 0) return;
  lines.push(markdown ? `### ${title}` : title);
  if (markdown) lines.push("");
  for (const item of items) lines.push(`- ${item}`);
  lines.push("");
}

function renderReport(delta: ChangelogDelta, markdown: boolean): string {
  const heading = markdown
    ? `## What's New (${displayVersion(delta.fromVersion)} -> ${displayVersion(delta.toVersion)})`
    : `What's New (${displayVersion(delta.fromVersion)} -> ${displayVersion(delta.toVersion)})`;
  const lines = [heading, ""];
  if (!changelogDeltaHasNotes(delta)) {
    lines.push("No documented changes in this range.");
    return `${lines.join("\n")}\n`;
  }
  for (const [key, title] of GROUP_TITLES) appendGroup(lines, delta[key], title, markdown);
  if (lines[lines.length - 1] === "") lines.pop();
  return `${lines.join("\n")}\n`;
}

/** Render a What's New report for `delta`. */
export function formatChangelogDelta(delta: ChangelogDelta, format: ChangelogDeltaFormat = "text"): string {
  if (format === "json") return `${JSON.stringify(delta, null, 2)}\n`;
  return renderReport(delta, format === "markdown");
}
