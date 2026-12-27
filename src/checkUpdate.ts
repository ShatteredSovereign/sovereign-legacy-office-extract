/**
 * Manual npm registry lookup used only by the explicit `update` command.
 *
 * @packageDocumentation
 */
import { PACKAGE_VERSION } from "./feedback.js";
import type { CheckUpdateResult } from "./types.js";

const PACKAGE_NAME = "sovereign-legacy-office-extract";
const DEFAULT_REGISTRY_URL = `https://registry.npmjs.org/${PACKAGE_NAME}/latest`;

function parseSemver(version: string): readonly [number, number, number] | null {
  const clean = version.trim().replace(/^v/, "").split("-")[0] ?? "";
  const parts = clean.split(".");
  if (parts.length !== 3) return null;
  const nums = parts.map((p) => Number.parseInt(p, 10));
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0];
}

/** Return true when `latest` has strictly higher semver precedence than `current`. */
export function isNewerVersion(latest: string, current: string): boolean {
  const l = parseSemver(latest);
  const c = parseSemver(current);
  if (l === null || c === null) return latest !== current;
  if (l[0] !== c[0]) return l[0] > c[0];
  if (l[1] !== c[1]) return l[1] > c[1];
  return l[2] > c[2];
}

/** Optional HTTP client and timeout overrides for {@link checkForUpdate}. */
export interface CheckUpdateOptions {
  readonly currentVersion?: string;
  readonly registryUrl?: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

function makeStatusResult(
  currentVersion: string,
  status: "not-published" | "error",
  message: string,
): CheckUpdateResult {
  return {
    packageName: PACKAGE_NAME,
    currentVersion,
    latestVersion: null,
    updateAvailable: false,
    status,
    message,
  };
}

function evaluateLatestVersion(currentVersion: string, latestVersion: string): CheckUpdateResult {
  const updateAvailable = isNewerVersion(latestVersion, currentVersion);
  return {
    packageName: PACKAGE_NAME,
    currentVersion,
    latestVersion,
    updateAvailable,
    status: updateAvailable ? "update-available" : "up-to-date",
    message: updateAvailable
      ? `Update available: ${currentVersion} -> ${latestVersion}. Run: npm install -g ${PACKAGE_NAME}@latest`
      : `${PACKAGE_NAME} is up to date (${currentVersion}).`,
  };
}

async function parseRegistryResponse(response: Response, currentVersion: string): Promise<CheckUpdateResult> {
  const HTTP_NOT_FOUND = 404;
  if (response.status === HTTP_NOT_FOUND) {
    return makeStatusResult(
      currentVersion,
      "not-published",
      `${PACKAGE_NAME} is not yet published on npm (local version ${currentVersion}).`,
    );
  }
  if (!response.ok) {
    return makeStatusResult(currentVersion, "error", `Registry check failed with HTTP ${response.status}.`);
  }
  const body = (await response.json()) as { version?: unknown };
  if (typeof body.version !== "string") {
    return makeStatusResult(currentVersion, "error", "Registry response did not include a valid version field.");
  }
  return evaluateLatestVersion(currentVersion, body.version);
}

/**
 * Manual-only npm registry lookup for explicit `update`. Never called automatically.
 */
export async function checkUpdate(options: CheckUpdateOptions = {}): Promise<CheckUpdateResult> {
  const currentVersion = options.currentVersion ?? PACKAGE_VERSION;
  const registryUrl = options.registryUrl ?? DEFAULT_REGISTRY_URL;
  const timeoutMs = options.timeoutMs ?? 5000;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;

  try {
    const response = await fetchFn(registryUrl, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    return await parseRegistryResponse(response, currentVersion);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return makeStatusResult(currentVersion, "error", `Could not reach npm registry: ${detail}`);
  }
}
