/**
 * Keep a Changelog parser for Sovereign Suite Features / Bug fixes / Tax-law updates.
 *
 * @packageDocumentation
 */

/** Grouped changelog buckets used by check-update and What's New. */
export type ChangelogGroup = "features" | "bugFixes" | "taxLawUpdates" | "changed";

/** One parsed release with notes mapped into the suite groups. */
export interface ChangelogRelease {
  readonly version: string;
  readonly date: string | null;
  readonly features: readonly string[];
  readonly bugFixes: readonly string[];
  readonly taxLawUpdates: readonly string[];
  readonly changed: readonly string[];
}

interface MutableRelease {
  version: string;
  date: string | null;
  features: string[];
  bugFixes: string[];
  taxLawUpdates: string[];
  changed: string[];
}

interface ParseState {
  readonly releases: MutableRelease[];
  current: MutableRelease | null;
  group: ChangelogGroup | null;
}

const VERSION_HEADER = /^##\s+\[?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\]?(?:\s+-\s+(\d{4}-\d{2}-\d{2}))?\s*$/;
const UNRELEASED_HEADER = /^##\s+\[?unreleased\]?\s*$/i;
const SECTION_HEADER = /^###\s+(.+?)\s*$/;
const BULLET = /^\s*[-*+]\s+(.+?)\s*$/;
const SEMVER_CORE = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
const MAX_CHANGELOG_CHARS = 1_048_576;

const SECTION_GROUPS: ReadonlyMap<string, ChangelogGroup> = new Map([
  ["added", "features"],
  ["features", "features"],
  ["new features", "features"],
  ["fixed", "bugFixes"],
  ["bug fixes", "bugFixes"],
  ["bug fix", "bugFixes"],
  ["tax-law updates", "taxLawUpdates"],
  ["tax law updates", "taxLawUpdates"],
  ["statutory updates", "taxLawUpdates"],
  ["changed", "changed"],
  ["breaking", "changed"],
  ["breaking changes", "changed"],
  ["deprecated", "changed"],
  ["removed", "changed"],
  ["security", "changed"],
]);

/** Normalize a version or tag to semver core, or null when malformed. */
export function normalizeVersion(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  return SEMVER_CORE.exec(raw.trim())?.[1] ?? null;
}

function versionParts(raw: string): readonly [number, number, number] {
  const core = (normalizeVersion(raw) ?? "0.0.0").split("-")[0] ?? "0.0.0";
  const [major, minor, patch] = core.split(".").map((part) => Number(part));
  return [major ?? 0, minor ?? 0, patch ?? 0];
}

/** Compare two normalized semver strings. */
export function compareSemver(left: string, right: string): number {
  const a = versionParts(left);
  const b = versionParts(right);
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  return a[2] - b[2];
}

function emptyMutable(version: string, date: string | null): MutableRelease {
  return { version, date, features: [], bugFixes: [], taxLawUpdates: [], changed: [] };
}

function freezeRelease(entry: MutableRelease): ChangelogRelease {
  return {
    version: entry.version,
    date: entry.date,
    features: entry.features,
    bugFixes: entry.bugFixes,
    taxLawUpdates: entry.taxLawUpdates,
    changed: entry.changed,
  };
}

function parseVersionHeader(line: string): MutableRelease | null {
  if (UNRELEASED_HEADER.test(line)) return emptyMutable("unreleased", null);
  const match = VERSION_HEADER.exec(line);
  if (match?.[1] === undefined) return null;
  return emptyMutable(match[1], match[2] ?? null);
}

function startReleaseIfHeader(state: ParseState, line: string): boolean {
  const next = parseVersionHeader(line);
  if (next === null) return false;
  if (state.current !== null) state.releases.push(state.current);
  state.current = next;
  state.group = null;
  return true;
}

function normalizeSectionTitle(title: string): string {
  return title.trim().toLowerCase().replace(/[:#]+$/g, "").trim();
}

function applySectionHeader(state: ParseState, line: string): boolean {
  const match = SECTION_HEADER.exec(line);
  if (match?.[1] === undefined) return false;
  state.group = SECTION_GROUPS.get(normalizeSectionTitle(match[1])) ?? "changed";
  return true;
}

function classifyUnsectionedBullet(item: string): ChangelogGroup {
  const lower = item.toLowerCase();
  if (lower.startsWith("added") || lower.startsWith("new ")) return "features";
  if (lower.startsWith("fixed") || lower.startsWith("fix ")) return "bugFixes";
  if (lower.startsWith("tax-law") || lower.startsWith("statutory")) return "taxLawUpdates";
  return "changed";
}

function appendBullet(current: MutableRelease, group: ChangelogGroup | null, line: string): void {
  const match = BULLET.exec(line);
  if (match?.[1] === undefined) return;
  const item = match[1].trim();
  if (item === "") return;
  current[group ?? classifyUnsectionedBullet(item)].push(item);
}

function consumeChangelogLine(state: ParseState, rawLine: string): void {
  const line = rawLine.replace(/\s+$/, "");
  if (startReleaseIfHeader(state, line)) return;
  if (state.current === null) return;
  if (applySectionHeader(state, line)) return;
  appendBullet(state.current, state.group, line);
}

/** Parse Keep a Changelog markdown into release records. Never throws. */
export function parseChangelogMarkdown(markdown: unknown): ChangelogRelease[] {
  if (typeof markdown !== "string" || markdown.trim() === "") return [];
  const text = markdown.length > MAX_CHANGELOG_CHARS ? markdown.slice(0, MAX_CHANGELOG_CHARS) : markdown;
  const state: ParseState = { releases: [], current: null, group: null };
  for (const rawLine of text.split(/\r?\n/)) consumeChangelogLine(state, rawLine);
  if (state.current !== null) state.releases.push(state.current);
  return state.releases.map(freezeRelease);
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim() !== "");
}

function releaseFromManifestItem(item: unknown): ChangelogRelease | null {
  if (typeof item !== "object" || item === null) return null;
  const record = item as Record<string, unknown>;
  const version = normalizeVersion(record["version"] ?? record["tag_name"]);
  if (version === null) return null;
  const date = typeof record["date"] === "string" ? record["date"] : null;
  return {
    version,
    date,
    features: stringList(record["features"] ?? record["added"]),
    bugFixes: stringList(record["bugFixes"] ?? record["fixed"]),
    taxLawUpdates: stringList(record["taxLawUpdates"]),
    changed: stringList(record["changed"]),
  };
}

function manifestList(input: unknown): unknown[] {
  if (Array.isArray(input)) return input;
  if (typeof input !== "object" || input === null) return [];
  const releases = (input as { releases?: unknown }).releases;
  return Array.isArray(releases) ? releases : [];
}

/** Parse a JSON release manifest or GitHub-style release array. */
export function parseReleaseManifest(input: unknown): ChangelogRelease[] {
  const out: ChangelogRelease[] = [];
  for (const item of manifestList(input)) {
    const release = releaseFromManifestItem(item);
    if (release !== null) out.push(release);
  }
  return out;
}
